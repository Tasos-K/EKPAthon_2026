"""Loopback-only Python API for the EKPAthon local pilot.

This is a backend service for an existing frontend to call later. It does not
render pages and does not connect to Apple, Google, cloud databases, or AI APIs.
"""

from __future__ import annotations

import hashlib
import ipaddress
import os
import secrets
import sqlite3
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Response, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field

from database import db_session, initialize_database
from security_local import LocalCredentialStore


app = FastAPI(title="EKPAthon Local API", version="0.1.0", docs_url="/api/docs")
router = APIRouter()
bearer = HTTPBearer(auto_error=False)

configured_origins = [
    origin.strip()
    for origin in os.environ.get(
        "EKPATHON_CORS_ORIGINS", "http://localhost:3000,http://localhost:5173"
    ).split(",")
    if origin.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=configured_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

_login_lock = threading.Lock()
_login_failures: dict[str, deque[float]] = defaultdict(deque)


def _is_loopback_host(host: str | None) -> bool:
    try:
        return host is not None and ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


@app.middleware("http")
async def enforce_loopback_only(request, call_next):
    """Reject non-loopback clients even if someone launches Uvicorn on 0.0.0.0."""
    client = request.client
    local = client is not None and _is_loopback_host(client.host)
    if not local:
        return Response(content="Η εφαρμογή δέχεται συνδέσεις μόνο από αυτή τη συσκευή.", status_code=403)
    return await call_next(request)


def _check_login_rate(login_name: str, failed: bool | None = None) -> None:
    now = time.monotonic()
    key = login_name.casefold()
    with _login_lock:
        attempts = _login_failures[key]
        while attempts and now - attempts[0] > 60:
            attempts.popleft()
        if failed is None and len(attempts) >= 5:
            raise HTTPException(status_code=429, detail="Έγιναν πολλές προσπάθειες σύνδεσης. Περίμενε λίγο και δοκίμασε ξανά.")
        if failed is True:
            attempts.append(now)
        elif failed is False:
            attempts.clear()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.isoformat(timespec="seconds").replace("+00:00", "Z")


def _token_digest(token: str) -> str:
    # Tokens are random 256-bit values; a fast digest is appropriate for lookup.
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def _audit(connection, actor: str | None, event: str, object_id: str | None = None) -> None:
    connection.execute(
        "INSERT INTO security_audit_events(actor_user_id, event_code, object_kind, object_id) "
        "VALUES (?, ?, 'user', ?)",
        (actor, event, object_id),
    )


def _new_session(connection, user_id: str) -> str:
    token = secrets.token_urlsafe(32)
    expires = _iso(_utc_now() + timedelta(hours=12))
    connection.execute(
        "INSERT INTO local_sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)",
        (_token_digest(token), user_id, expires),
    )
    return token


class RegisterRequest(BaseModel):
    login_name: str = Field(min_length=3, max_length=40, pattern=r"^[A-Za-z0-9_.-]+$")
    password: str = Field(min_length=12, max_length=1024)
    display_name: str | None = Field(default=None, max_length=80)
    age_band: str = Field(default="unknown", pattern=r"^(5_14|15_17|18_plus|unknown)$")
    role: Literal["learner", "therapist"] = "learner"


class LoginRequest(BaseModel):
    login_name: str = Field(min_length=3, max_length=40)
    password: str = Field(min_length=1, max_length=1024)


class ProfilePatch(BaseModel):
    display_name: str | None = Field(default=None, max_length=80)
    age_band: str | None = Field(default=None, pattern=r"^(5_14|15_17|18_plus|unknown)$")
    locale: str | None = Field(default=None, min_length=2, max_length=20)
    timezone: str | None = Field(default=None, min_length=1, max_length=80)
    target_language: str | None = Field(default=None, min_length=2, max_length=20)
    text_size: str | None = Field(default=None, pattern=r"^(small|medium|large|extra_large)$")
    high_contrast: bool | None = None
    captions_enabled: bool | None = None
    reduced_motion: bool | None = None
    feedback_style: str | None = Field(default=None, pattern=r"^(supportive|brief|detailed)$")


class SubscriptionChange(BaseModel):
    plan_code: str = Field(pattern=r"^(free|premium|therapist)$")


class GameLevelComplete(BaseModel):
    game_code: Literal["forbidden_word", "journalist", "grammar_companion", "thinking_companion", "emotion_island", "defend_your_idea", "daily_life_simulator"]
    level_number: int = Field(ge=1, le=5)
    score: int = Field(ge=0, le=100)
    duration_seconds: int = Field(ge=0, le=86400)
    idempotency_key: UUID


class CosmeticEquip(BaseModel):
    cosmetic_code: Literal["leaf_crown", "sun_spark", "violet_bloom", "coral_bow", "golden_wings", "rainbow_petals"]


class TherapistGameAssignmentCreate(BaseModel):
    client_user_id: str = Field(min_length=1, max_length=64)
    game_code: Literal[
        "forbidden_word", "journalist", "grammar_companion", "thinking_companion",
        "emotion_island", "defend_your_idea", "daily_life_simulator",
    ]
    level_number: int = Field(ge=1, le=5)


class PracticeSessionCreate(BaseModel):
    idempotency_key: UUID
    game_code: str = Field(pattern=r"^(forbidden_word|defend_your_idea|daily_life_simulator|storytelling|custom)$")
    skill_code: str | None = Field(default=None, max_length=48)
    language_code: str = Field(default="el", min_length=2, max_length=12)
    duration_seconds: int | None = Field(default=None, ge=0, le=86400)
    hints_used: int = Field(default=0, ge=0, le=100)
    completion_status: str = Field(default="completed", pattern=r"^(started|completed|abandoned)$")
    score: int | None = Field(default=None, ge=0, le=100)


def _current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> dict:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Χρειάζεται να συνδεθείς.")
    digest = _token_digest(credentials.credentials)
    with db_session() as connection:
        row = connection.execute(
            "SELECT u.id, u.login_name FROM local_sessions s "
            "JOIN users u ON u.id = s.user_id "
            "WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.status = 'active'",
            (digest, _iso(_utc_now())),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Η σύνδεση έληξε ή δεν είναι έγκυρη. Συνδέσου ξανά.")
    return {"id": row["id"], "login_name": row["login_name"]}


@app.on_event("startup")
def startup() -> None:
    initialize_database()


@router.get("/api/health")
def health() -> dict:
    # Intentionally does not expose paths, secrets, or database contents.
    return {"status": "ok", "mode": "local"}


@router.get("/api/meta")
def metadata() -> dict:
    return {"auth_mode": "local_pilot", "social_login_enabled": False, "database": "sqlite"}


@router.post("/api/auth/register", status_code=status.HTTP_201_CREATED)
def register(body: RegisterRequest) -> dict:
    user_id = str(uuid4())
    credential_ref = user_id
    credentials = LocalCredentialStore()
    try:
        credentials.set_password(credential_ref, body.password)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail="Δεν είναι διαθέσιμη η ασφαλής αποθήκευση κωδικών στη συσκευή.") from exc
    try:
        with db_session() as connection:
            connection.execute(
                "INSERT INTO users(id, login_name, display_name, age_band) VALUES (?, ?, ?, ?)",
                (user_id, body.login_name, body.display_name, body.age_band),
            )
            connection.execute(
                "INSERT INTO local_credentials(user_id, credential_ref) VALUES (?, ?)",
                (user_id, credential_ref),
            )
            connection.execute("INSERT INTO user_roles(user_id, role_code) VALUES (?, ?)", (user_id, body.role))
            free_price = connection.execute(
                "SELECT id FROM subscription_prices WHERE plan_code = 'free' AND valid_until IS NULL "
                "ORDER BY valid_from DESC LIMIT 1"
            ).fetchone()
            connection.execute(
                "INSERT INTO subscriptions(id, plan_code, user_id, price_id, status, billing_provider) "
                "VALUES (?, 'free', ?, ?, 'active', 'local_demo')",
                (str(uuid4()), user_id, free_price["id"] if free_price else None),
            )
            token = _new_session(connection, user_id)
            _audit(connection, user_id, "account_created")
    except sqlite3.IntegrityError as exc:
        credentials.delete(credential_ref)
        raise HTTPException(status_code=409, detail="Αυτό το όνομα χρήστη χρησιμοποιείται ήδη.") from exc
    except Exception:
        credentials.delete(credential_ref)
        raise
    return {"access_token": token, "token_type": "bearer", "expires_in": 43200, "user_id": user_id, "role": body.role}


@router.post("/api/auth/login")
def login(body: LoginRequest) -> dict:
    _check_login_rate(body.login_name)
    with db_session() as connection:
        user = connection.execute(
            "SELECT u.id, c.credential_ref, c.status AS credential_status "
            "FROM users u JOIN local_credentials c ON c.user_id = u.id "
            "WHERE u.login_name = ? AND u.status = 'active'",
            (body.login_name,),
        ).fetchone()
    if user is None or user["credential_status"] != "active":
        try:
            LocalCredentialStore().verify_dummy_password(body.password)
        except RuntimeError as exc:
            raise HTTPException(status_code=503, detail="Δεν είναι διαθέσιμη η ασφαλής αποθήκευση κωδικών στη συσκευή.") from exc
        _check_login_rate(body.login_name, failed=True)
        raise HTTPException(status_code=401, detail="Λάθος όνομα χρήστη ή κωδικός.")
    try:
        valid = LocalCredentialStore().verify_password(user["credential_ref"], body.password)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail="Δεν είναι διαθέσιμη η ασφαλής αποθήκευση κωδικών στη συσκευή.") from exc
    if not valid:
        _check_login_rate(body.login_name, failed=True)
        raise HTTPException(status_code=401, detail="Λάθος όνομα χρήστη ή κωδικός.")
    _check_login_rate(body.login_name, failed=False)
    with db_session() as connection:
        connection.execute("DELETE FROM local_sessions WHERE expires_at <= ?", (_iso(_utc_now()),))
        token = _new_session(connection, user["id"])
        _audit(connection, user["id"], "login_succeeded")
    return {"access_token": token, "token_type": "bearer", "expires_in": 43200, "user_id": user["id"]}


@router.post("/api/auth/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(user: Annotated[dict, Depends(_current_user)], credentials: Annotated[HTTPAuthorizationCredentials, Depends(bearer)]) -> Response:
    digest = _token_digest(credentials.credentials)
    with db_session() as connection:
        connection.execute(
            "UPDATE local_sessions SET revoked_at = ? WHERE token_hash = ? AND user_id = ?",
            (_iso(_utc_now()), digest, user["id"]),
        )
        _audit(connection, user["id"], "logout")
    return Response(status_code=204)


@router.get("/api/me")
def get_profile(user: Annotated[dict, Depends(_current_user)]) -> dict:
    with db_session() as connection:
        row = connection.execute(
            "SELECT id, login_name, display_name, age_band, locale, timezone, target_language, "
            "text_size, high_contrast, captions_enabled, reduced_motion, feedback_style, created_at "
            "FROM users WHERE id = ?",
            (user["id"],),
        ).fetchone()
        roles = connection.execute(
            "SELECT role_code FROM user_roles WHERE user_id = ? ORDER BY role_code", (user["id"],)
        ).fetchall()
    profile = dict(row)
    profile["roles"] = [item["role_code"] for item in roles]
    return profile


@router.patch("/api/me")
def update_profile(body: ProfilePatch, user: Annotated[dict, Depends(_current_user)]) -> dict:
    fields = body.model_dump(exclude_unset=True)
    if not fields:
        return get_profile(user)
    allowed = {
        "display_name", "age_band", "locale", "timezone", "target_language",
        "text_size", "high_contrast", "captions_enabled", "reduced_motion", "feedback_style",
    }
    updates = {key: value for key, value in fields.items() if key in allowed}
    columns = ", ".join(f"{column} = ?" for column in updates)
    with db_session() as connection:
        connection.execute(
            f"UPDATE users SET {columns}, updated_at = ? WHERE id = ?",
            (*updates.values(), _iso(_utc_now()), user["id"]),
        )
        _audit(connection, user["id"], "profile_updated")
    return get_profile(user)


@router.get("/api/me/subscription")
def get_subscription(user: Annotated[dict, Depends(_current_user)]) -> dict:
    with db_session() as connection:
        row = connection.execute(
            "SELECT s.plan_code, p.display_name AS plan_name, s.status, "
            "pr.amount_minor, pr.currency, pr.billing_interval, pr.tax_included "
            "FROM subscriptions s JOIN subscription_plans p ON p.plan_code = s.plan_code "
            "LEFT JOIN subscription_prices pr ON pr.id = s.price_id "
            "WHERE s.user_id = ? AND s.status IN ('trialing', 'active', 'past_due', 'paused') "
            "ORDER BY s.created_at DESC LIMIT 1",
            (user["id"],),
        ).fetchone()
        roles = connection.execute(
            "SELECT role_code FROM user_roles WHERE user_id = ?", (user["id"],)
        ).fetchall()
        sponsor = connection.execute(
            "SELECT l.organization_id, therapist.display_name AS therapist_name, o.display_name AS organization_name, "
            "CASE WHEN l.organization_id IS NOT NULL THEN 'clinic' ELSE 'therapist' END AS sponsor_type "
            "FROM therapist_client_links l "
            "JOIN users therapist ON therapist.id = l.therapist_user_id "
            "LEFT JOIN organizations o ON o.id = l.organization_id "
            "WHERE l.client_user_id = ? AND l.status = 'active' AND l.client_approved_at IS NOT NULL "
            "AND ((l.organization_id IS NULL AND EXISTS ("
            "  SELECT 1 FROM subscriptions ts WHERE ts.user_id = l.therapist_user_id "
            "  AND ts.plan_code = 'therapist' AND ts.status = 'active')) OR "
            "(l.organization_id IS NOT NULL AND EXISTS ("
            "  SELECT 1 FROM subscriptions os WHERE os.organization_id = l.organization_id "
            "  AND os.plan_code = 'clinic' AND os.status = 'active'))) "
            "ORDER BY l.created_at DESC LIMIT 1",
            (user["id"],),
        ).fetchone()
    role_codes = [item["role_code"] for item in roles]
    if sponsor:
        return {
            "plan_code": "premium", "plan_name": "Προνομιακός", "status": "active",
            "amount_minor": 0, "currency": "EUR", "billing_interval": "month", "tax_included": 1,
            "personal_plan_code": row["plan_code"] if row else "free",
            "entitlement_source": "clinic_sponsored" if sponsor["sponsor_type"] == "clinic" else "therapist_sponsored",
            "sponsor_name": sponsor["organization_name"] or sponsor["therapist_name"],
            "can_change_plan": False,
        }
    result = dict(row) if row else {
        "plan_code": "free", "plan_name": "Δωρεάν", "status": "active",
        "amount_minor": 0, "currency": "EUR", "billing_interval": "month", "tax_included": 1,
    }
    result["plan_name"] = {
        "free": "Δωρεάν",
        "premium": "Προνομιακός",
        "therapist": "Λογοθεραπευτής",
        "clinic": "Κέντρο λογοθεραπείας",
    }.get(result["plan_code"], result["plan_name"])
    result["personal_plan_code"] = result["plan_code"]
    result["entitlement_source"] = "personal"
    result["can_change_plan"] = "learner" in role_codes and result["plan_code"] in {"free", "premium"}
    return result


@router.put("/api/me/subscription")
def set_demo_subscription(body: SubscriptionChange, user: Annotated[dict, Depends(_current_user)]) -> dict:
    """Select a local demo plan. This route does not charge money or verify payment."""
    with db_session() as connection:
        roles = connection.execute(
            "SELECT role_code FROM user_roles WHERE user_id = ?", (user["id"],)
        ).fetchall()
        if "learner" not in {item["role_code"] for item in roles}:
            raise HTTPException(status_code=403, detail="Αυτός ο λογαριασμός δεν μπορεί να διαχειριστεί ατομικό πρόγραμμα χρήστη.")
        sponsored = connection.execute(
            "SELECT 1 FROM therapist_client_links WHERE client_user_id = ? AND status = 'active' "
            "AND client_approved_at IS NOT NULL LIMIT 1",
            (user["id"],),
        ).fetchone()
        if sponsored:
            raise HTTPException(status_code=403, detail="Η πρόσβαση Προνομιακού διαχειρίζεται ο επαγγελματίας που σε υποστηρίζει.")
        price = connection.execute(
            "SELECT p.id, s.plan_scope FROM subscription_plans s "
            "LEFT JOIN subscription_prices p ON p.plan_code = s.plan_code "
            "AND p.valid_from <= ? AND (p.valid_until IS NULL OR p.valid_until > ?) "
            "WHERE s.plan_code = ? AND s.active = 1 ORDER BY p.valid_from DESC LIMIT 1",
            (_iso(_utc_now()), _iso(_utc_now()), body.plan_code),
        ).fetchone()
        if price is None or price["plan_scope"] != "user":
            raise HTTPException(status_code=400, detail="Το πρόγραμμα δεν είναι διαθέσιμο για ατομικό τοπικό λογαριασμό.")
        connection.execute(
            "UPDATE subscriptions SET status = 'canceled', updated_at = ? "
            "WHERE user_id = ? AND status IN ('trialing', 'active', 'past_due', 'paused')",
            (_iso(_utc_now()), user["id"]),
        )
        connection.execute(
            "INSERT INTO subscriptions(id, plan_code, user_id, price_id, status, billing_provider) "
            "VALUES (?, ?, ?, ?, 'active', 'local_demo')",
            (str(uuid4()), body.plan_code, user["id"], price["id"]),
        )
        _audit(connection, user["id"], "demo_plan_changed")
    return get_subscription(user)


@router.get("/api/me/progress")
def get_progress(user: Annotated[dict, Depends(_current_user)]) -> dict:
    with db_session() as connection:
        skills = connection.execute(
            "SELECT p.skill_code, c.display_name, p.attempts_count, p.completed_count, "
            "p.average_score, p.last_practiced_at FROM user_skill_progress p "
            "JOIN skill_catalog c ON c.skill_code = p.skill_code WHERE p.user_id = ? ORDER BY c.display_name",
            (user["id"],),
        ).fetchall()
        xp = connection.execute(
            "SELECT coalesce(sum(amount), 0) AS total_xp FROM xp_ledger WHERE user_id = ?",
            (user["id"],),
        ).fetchone()["total_xp"]
    return {"total_xp": xp, "skills": [dict(row) for row in skills]}




GAME_CODES = ("forbidden_word", "journalist", "grammar_companion", "thinking_companion", "emotion_island", "defend_your_idea", "daily_life_simulator")
GAME_TITLES = {
    "forbidden_word": "Πες το αλλιώς",
    "journalist": "Ο Δημοσιογράφος",
    "grammar_companion": "Σύντροφος Γραμματικής",
    "thinking_companion": "Σύντροφος Σκέψης",
    "emotion_island": "Νησί Συναισθημάτων",
    "defend_your_idea": "Υπερασπίσου την Ιδέα σου",
    "daily_life_simulator": "Καθημερινές Συνομιλίες",
}
COSMETICS = {"leaf_crown":50,"sun_spark":100,"violet_bloom":200,"coral_bow":350,"golden_wings":500,"rainbow_petals":750}

def _game_progress_payload(connection, user_id: str) -> dict:
    rows=connection.execute("SELECT game_code,level_number,best_stars,best_score,attempts,completed_at FROM user_game_progress WHERE user_id=?",(user_id,)).fetchall()
    games={code:{"unlocked_level":1,"levels":{}} for code in GAME_CODES}
    for r in rows:
        g=games.setdefault(r["game_code"],{"unlocked_level":1,"levels":{}})
        g["levels"][str(r["level_number"])]=dict(r)
        g["unlocked_level"]=max(g["unlocked_level"],min(5,r["level_number"]+1))
    xp=connection.execute("SELECT coalesce(sum(amount),0) FROM xp_ledger WHERE user_id=?",(user_id,)).fetchone()[0]
    badges=[r[0] for r in connection.execute("SELECT badge_code FROM user_badges WHERE user_id=?",(user_id,)).fetchall()]
    owned=[r[0] for r in connection.execute("SELECT cosmetic_code FROM user_game_cosmetics WHERE user_id=?",(user_id,)).fetchall()]
    equipped=connection.execute("SELECT cosmetic_code FROM user_game_cosmetics WHERE user_id=? AND equipped=1 LIMIT 1",(user_id,)).fetchone()
    for code,threshold in COSMETICS.items():
        if xp>=threshold and code not in owned:
            connection.execute("INSERT OR IGNORE INTO user_game_cosmetics(user_id,cosmetic_code) VALUES(?,?)",(user_id,code));owned.append(code)
    return {"total_xp":xp,"games":games,"badges":badges,"cosmetics":owned,"equipped":equipped[0] if equipped else None}

def _professional_link_scope(connection, user_id: str) -> tuple[str, tuple[str, ...]]:
    roles = {
        row["role_code"]
        for row in connection.execute(
            "SELECT role_code FROM user_roles WHERE user_id = ?", (user_id,)
        ).fetchall()
    }
    clauses = []
    params: list[str] = []
    if "therapist" in roles:
        clauses.append("l.therapist_user_id = ?")
        params.append(user_id)
    if "org_admin" in roles:
        clauses.append(
            "l.organization_id IN (SELECT organization_id FROM organization_memberships "
            "WHERE user_id = ? AND membership_role IN ('owner', 'admin') AND status = 'active')"
        )
        params.append(user_id)
    if not clauses:
        raise HTTPException(status_code=403, detail="Απαιτείται λογαριασμός επαγγελματία.")
    return "(" + " OR ".join(clauses) + ")", tuple(params)


@router.get("/api/me/therapist/clients")
def list_therapist_clients(user: Annotated[dict, Depends(_current_user)]) -> list[dict]:
    with db_session() as connection:
        scope, params = _professional_link_scope(connection, user["id"])
        rows = connection.execute(
            "SELECT DISTINCT c.id AS client_user_id, "
            "coalesce(nullif(c.display_name, ''), 'Πελάτης') AS display_name "
            "FROM therapist_client_links l JOIN users c ON c.id = l.client_user_id "
            "WHERE l.status = 'active' AND l.client_approved_at IS NOT NULL AND " + scope +
            " ORDER BY display_name COLLATE NOCASE",
            params,
        ).fetchall()
    return [dict(row) for row in rows]


@router.get("/api/me/therapist/assignments")
def list_therapist_game_assignments(user: Annotated[dict, Depends(_current_user)]) -> list[dict]:
    with db_session() as connection:
        scope, params = _professional_link_scope(connection, user["id"])
        rows = connection.execute(
            "SELECT a.id, a.game_code, a.level_number, a.status, a.created_at, a.started_at, a.completed_at, "
            "l.client_user_id, coalesce(nullif(c.display_name, ''), 'Πελάτης') AS client_display_name "
            "FROM therapist_game_assignments a "
            "JOIN therapist_client_links l ON l.id = a.therapist_client_link_id "
            "JOIN users c ON c.id = l.client_user_id "
            "WHERE l.status = 'active' AND l.client_approved_at IS NOT NULL AND " + scope +
            " ORDER BY a.created_at DESC LIMIT 100",
            params,
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        item["game_title"] = GAME_TITLES[item["game_code"]]
        result.append(item)
    return result


@router.post("/api/me/therapist/assignments", status_code=status.HTTP_201_CREATED)
def assign_game_to_client(
    body: TherapistGameAssignmentCreate,
    user: Annotated[dict, Depends(_current_user)],
) -> dict:
    with db_session() as connection:
        scope, params = _professional_link_scope(connection, user["id"])
        link = connection.execute(
            "SELECT l.id FROM therapist_client_links l "
            "WHERE l.client_user_id = ? AND l.status = 'active' AND l.client_approved_at IS NOT NULL "
            "AND " + scope + " ORDER BY l.created_at DESC LIMIT 1",
            (body.client_user_id, *params),
        ).fetchone()
        if link is None:
            raise HTTPException(status_code=404, detail="Δεν βρέθηκε εγκεκριμένη σύνδεση με αυτόν τον πελάτη.")
        if body.game_code == "grammar_companion":
            entitlement = get_subscription({"id": body.client_user_id})
            if entitlement.get("plan_code") != "premium":
                raise HTTPException(status_code=403, detail="Η ανάθεση του παιχνιδιού «Σύντροφος Γραμματικής» απαιτεί πρόσβαση Προνομιακού.")
        assignment_id = str(uuid4())
        try:
            connection.execute(
                "INSERT INTO therapist_game_assignments "
                "(id, therapist_client_link_id, assigned_by_user_id, game_code, level_number) "
                "VALUES (?, ?, ?, ?, ?)",
                (assignment_id, link["id"], user["id"], body.game_code, body.level_number),
            )
        except sqlite3.IntegrityError as exc:
            raise HTTPException(status_code=409, detail="Αυτό το επίπεδο έχει ήδη ανατεθεί στον χρήστη.") from exc
        _audit(connection, user["id"], "game_assigned", assignment_id)
    return {
        "id": assignment_id,
        "client_user_id": body.client_user_id,
        "game_code": body.game_code,
        "game_title": GAME_TITLES[body.game_code],
        "level_number": body.level_number,
        "status": "assigned",
    }


@router.get("/api/me/game-assignments")
def list_my_game_assignments(user: Annotated[dict, Depends(_current_user)]) -> list[dict]:
    with db_session() as connection:
        rows = connection.execute(
            "SELECT a.id, a.game_code, a.level_number, a.status, a.created_at, a.started_at, "
            "coalesce(nullif(pro.display_name, ''), 'Ο/Η λογοθεραπευτής/τρια') AS assigned_by_name "
            "FROM therapist_game_assignments a "
            "JOIN therapist_client_links l ON l.id = a.therapist_client_link_id "
            "JOIN users pro ON pro.id = a.assigned_by_user_id "
            "WHERE l.client_user_id = ? AND l.status = 'active' AND l.client_approved_at IS NOT NULL "
            "AND a.status IN ('assigned', 'started') ORDER BY a.created_at DESC LIMIT 50",
            (user["id"],),
        ).fetchall()
    result = []
    for row in rows:
        item = dict(row)
        item["game_title"] = GAME_TITLES[item["game_code"]]
        result.append(item)
    return result


@router.post("/api/me/game-assignments/{assignment_id}/start")
def start_my_game_assignment(
    assignment_id: str,
    user: Annotated[dict, Depends(_current_user)],
) -> dict:
    with db_session() as connection:
        cursor = connection.execute(
            "UPDATE therapist_game_assignments SET status = 'started', "
            "started_at = coalesce(started_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) "
            "WHERE id = ? AND status IN ('assigned', 'started') "
            "AND therapist_client_link_id IN ("
            "SELECT id FROM therapist_client_links WHERE client_user_id = ? "
            "AND status = 'active' AND client_approved_at IS NOT NULL)",
            (assignment_id, user["id"]),
        )
        if cursor.rowcount != 1:
            raise HTTPException(status_code=404, detail="Η ανάθεση δεν είναι διαθέσιμη.")
        row = connection.execute(
            "SELECT game_code, level_number FROM therapist_game_assignments WHERE id = ?",
            (assignment_id,),
        ).fetchone()
    return {"id": assignment_id, "game_code": row["game_code"], "level_number": row["level_number"], "status": "started"}


@router.get("/api/me/games/progress")
def get_game_progress(user: Annotated[dict, Depends(_current_user)]) -> dict:
    with db_session() as connection:
        return _game_progress_payload(connection,user["id"])

@router.post("/api/me/games/complete-level")
def complete_game_level(body: GameLevelComplete,user: Annotated[dict, Depends(_current_user)]) -> dict:
    stars=min(5,body.score//20)
    key=str(body.idempotency_key)
    with db_session() as connection:
        prior=connection.execute("SELECT stars,xp_awarded FROM game_attempts WHERE user_id=? AND idempotency_key=?",(user["id"],key)).fetchone()
        if prior:return {"stars":prior["stars"],"xp_awarded":prior["xp_awarded"],"replayed":True}
        if body.game_code=="grammar_companion":
            sub=get_subscription(user)
            if sub.get("plan_code")!="premium":raise HTTPException(status_code=403,detail="Το παιχνίδι «Σύντροφος Γραμματικής» απαιτεί πρόσβαση Προνομιακού.")
        current=connection.execute("SELECT best_stars FROM user_game_progress WHERE user_id=? AND game_code=? AND level_number=?",(user["id"],body.game_code,body.level_number)).fetchone()
        if body.level_number>1:
            prev=connection.execute("SELECT 1 FROM user_game_progress WHERE user_id=? AND game_code=? AND level_number=? AND completed_at IS NOT NULL",(user["id"],body.game_code,body.level_number-1)).fetchone()
            assigned=connection.execute(
                "SELECT 1 FROM therapist_game_assignments a JOIN therapist_client_links l ON l.id=a.therapist_client_link_id "
                "WHERE l.client_user_id=? AND l.status='active' AND l.client_approved_at IS NOT NULL "
                "AND a.game_code=? AND a.level_number=? AND a.status IN ('assigned','started') LIMIT 1",
                (user["id"],body.game_code,body.level_number),
            ).fetchone()
            if not prev and not assigned:raise HTTPException(status_code=403,detail="Ολοκλήρωσε πρώτα το προηγούμενο επίπεδο.")
        old_stars=current[0] if current else 0
        xp=max(0,stars-old_stars)*5
        attempt_id=str(uuid4())
        connection.execute("INSERT INTO game_attempts(id,user_id,game_code,level_number,idempotency_key,score,stars,xp_awarded,duration_seconds) VALUES(?,?,?,?,?,?,?,?,?)",(attempt_id,user["id"],body.game_code,body.level_number,key,body.score,stars,xp,body.duration_seconds))
        connection.execute("INSERT INTO user_game_progress(user_id,game_code,level_number,best_stars,best_score,attempts,completed_at) VALUES(?,?,?,?,?,1,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(user_id,game_code,level_number) DO UPDATE SET best_stars=max(best_stars,excluded.best_stars),best_score=max(best_score,excluded.best_score),attempts=attempts+1,completed_at=coalesce(completed_at,excluded.completed_at)",(user["id"],body.game_code,body.level_number,stars,body.score))
        if xp:connection.execute("INSERT INTO xp_ledger(id,user_id,amount,reason_code) VALUES(?,?,?,'game_stars')",(str(uuid4()),user["id"],xp))
        connection.execute(
            "UPDATE therapist_game_assignments SET status='completed', "
            "completed_at=coalesce(completed_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) "
            "WHERE game_code=? AND level_number=? AND status IN ('assigned','started') "
            "AND therapist_client_link_id IN ("
            "SELECT id FROM therapist_client_links WHERE client_user_id=? "
            "AND status='active' AND client_approved_at IS NOT NULL)",
            (body.game_code,body.level_number,user["id"]),
        )
        done=connection.execute("SELECT game_code,count(*) n,sum(best_stars) stars FROM user_game_progress WHERE user_id=? GROUP BY game_code",(user["id"],)).fetchall()
        done_map={r["game_code"]:r["n"] for r in done};total_stars=sum(r["stars"] or 0 for r in done)
        awards=[]
        if sum(done_map.values())>=1:awards.append("first_voice")
        if total_stars>=25:awards.append("bright_bloom")
        if done_map.get("journalist",0)>=5:awards.append("storyteller")
        if done_map.get("emotion_island",0)>=5:awards.append("island_explorer")
        if done_map.get("daily_life_simulator",0)>=5:awards.append("daily_hero")
        if len(done_map)>=len(GAME_CODES):awards.append("verbloom_master")
        for badge in awards:connection.execute("INSERT OR IGNORE INTO user_badges(user_id,badge_code) VALUES(?,?)",(user["id"],badge))
        _audit(connection,user["id"],"game_level_completed",attempt_id)
    return {"stars":stars,"xp_awarded":xp,"replayed":False}

@router.put("/api/me/games/cosmetics")
def equip_game_cosmetic(body:CosmeticEquip,user:Annotated[dict,Depends(_current_user)]) -> dict:
    threshold=COSMETICS[body.cosmetic_code]
    with db_session() as connection:
        xp=connection.execute("SELECT coalesce(sum(amount),0) FROM xp_ledger WHERE user_id=?",(user["id"],)).fetchone()[0]
        if xp<threshold:raise HTTPException(status_code=403,detail="Το αντικείμενο εμφάνισης δεν έχει ξεκλειδωθεί.")
        connection.execute("INSERT OR IGNORE INTO user_game_cosmetics(user_id,cosmetic_code) VALUES(?,?)",(user["id"],body.cosmetic_code))
        connection.execute("UPDATE user_game_cosmetics SET equipped=0 WHERE user_id=?",(user["id"],))
        connection.execute("UPDATE user_game_cosmetics SET equipped=1 WHERE user_id=? AND cosmetic_code=?",(user["id"],body.cosmetic_code))
    return {"equipped":body.cosmetic_code}


@router.post("/api/me/practice-sessions", status_code=status.HTTP_201_CREATED)
def save_practice_session(body: PracticeSessionCreate, user: Annotated[dict, Depends(_current_user)]) -> dict:
    """Persist a coarse game summary only; raw user text/audio is intentionally not accepted."""
    session_id = str(uuid4())
    completed_at = _iso(_utc_now()) if body.completion_status == "completed" else None
    with db_session() as connection:
        existing = connection.execute(
            "SELECT s.id, coalesce(x.amount, 0) AS xp_awarded FROM practice_sessions s "
            "LEFT JOIN xp_ledger x ON x.practice_session_id = s.id "
            "WHERE s.user_id = ? AND s.idempotency_key = ?",
            (user["id"], str(body.idempotency_key)),
        ).fetchone()
        if existing is not None:
            return {"session_id": existing["id"], "xp_awarded": existing["xp_awarded"],
                    "replayed": True, "stored_text_or_audio": False}
        today_count = connection.execute(
            "SELECT count(*) AS n FROM practice_sessions "
            "WHERE user_id = ? AND started_at >= strftime('%Y-%m-%dT00:00:00Z', 'now')",
            (user["id"],),
        ).fetchone()["n"]
        if today_count >= 100:
            raise HTTPException(status_code=429, detail="Έφτασες το ημερήσιο όριο νέων ασκήσεων.")
        completed_today = connection.execute(
            "SELECT count(*) AS n FROM practice_sessions "
            "WHERE user_id = ? AND completion_status = 'completed' "
            "AND started_at >= strftime('%Y-%m-%dT00:00:00Z', 'now')",
            (user["id"],),
        ).fetchone()["n"]
        if body.completion_status == "completed" and completed_today >= 10:
            raise HTTPException(status_code=429, detail="Έφτασες το ημερήσιο όριο ολοκληρωμένων ασκήσεων.")
        if body.skill_code is not None:
            valid_skill = connection.execute(
                "SELECT 1 FROM skill_catalog WHERE skill_code = ? AND active = 1", (body.skill_code,)
            ).fetchone()
            if valid_skill is None:
                raise HTTPException(status_code=400, detail="Άγνωστος κωδικός δεξιότητας.")
        connection.execute(
            "INSERT INTO practice_sessions(id, user_id, idempotency_key, game_code, skill_code, language_code, completed_at, "
            "duration_seconds, hints_used, completion_status, score) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (session_id, user["id"], str(body.idempotency_key), body.game_code, body.skill_code,
             body.language_code, completed_at, body.duration_seconds, body.hints_used,
             body.completion_status, None),
        )
        if body.skill_code is not None:
            progress = connection.execute(
                "SELECT count(*) AS attempts, sum(CASE WHEN completion_status = 'completed' THEN 1 ELSE 0 END) AS done, "
                "avg(score) AS avg_score, max(started_at) AS last_time FROM practice_sessions "
                "WHERE user_id = ? AND skill_code = ?",
                (user["id"], body.skill_code),
            ).fetchone()
            connection.execute(
                "INSERT INTO user_skill_progress(user_id, skill_code, attempts_count, completed_count, average_score, last_practiced_at) "
                "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, skill_code) DO UPDATE SET "
                "attempts_count = excluded.attempts_count, completed_count = excluded.completed_count, "
                "average_score = excluded.average_score, last_practiced_at = excluded.last_practiced_at, "
                "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                (user["id"], body.skill_code, progress["attempts"], progress["done"] or 0,
                 progress["avg_score"], progress["last_time"]),
            )
        xp_awarded = 0
        if body.completion_status == "completed":
            # Fixed reward; client-supplied score is deliberately not trusted or stored.
            xp_awarded = 10
            connection.execute(
                "INSERT INTO xp_ledger(id, user_id, amount, reason_code, practice_session_id) VALUES (?, ?, ?, ?, ?)",
                (str(uuid4()), user["id"], xp_awarded, "practice_completed", session_id),
            )
        _audit(connection, user["id"], "practice_session_saved")
    return {"session_id": session_id, "xp_awarded": xp_awarded, "replayed": False,
            "stored_text_or_audio": False}


@router.get("/api/me/practice-sessions")
def list_practice_sessions(user: Annotated[dict, Depends(_current_user)], limit: int = 50) -> list[dict]:
    if limit < 1 or limit > 100:
        raise HTTPException(status_code=400, detail="Το όριο πρέπει να είναι από 1 έως 100.")
    with db_session() as connection:
        rows = connection.execute(
            "SELECT id, game_code, skill_code, language_code, started_at, completed_at, duration_seconds, "
            "hints_used, completion_status, score FROM practice_sessions WHERE user_id = ? "
            "ORDER BY started_at DESC LIMIT ?",
            (user["id"], limit),
        ).fetchall()
    return [dict(row) for row in rows]


@router.delete("/api/me", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(user: Annotated[dict, Depends(_current_user)]) -> Response:
    # Account deletion cascades app-owned data. Backups, OS-vault cleanup, and legal retention
    # require the explicit lifecycle described in README before production use.
    with db_session() as connection:
        connection.execute("DELETE FROM users WHERE id = ?", (user["id"],))
    # Remove the now-orphaned local verifier after the database deletion succeeds.
    try:
        LocalCredentialStore().delete(user["id"])
    except RuntimeError:
        # The deleted account cannot sign in even if the OS vault is temporarily unavailable.
        pass
    return Response(status_code=204)


app.include_router(router)

def run_local() -> None:
    import uvicorn

    initialize_database()
    port = int(os.environ.get("EKPATHON_LOCAL_PORT", "8765"))
    # Bind only to loopback; do not change to 0.0.0.0 in the offline pilot.
    uvicorn.run("main:app", host="127.0.0.1", port=port, reload=False, access_log=False)


if __name__ == "__main__":
    run_local()
