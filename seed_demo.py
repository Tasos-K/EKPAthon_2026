"""Create synthetic EKPAthon demo accounts and sample progress locally.

This is repeatable for the bundled demo database. The same local-only demo
passphrase is set in the OS credential vault for each reserved demo account.
No diagnoses, real contact details, consent grants, transcripts, or recordings
are created.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import NAMESPACE_URL, uuid5

from database import db_session, initialize_database
from security_local import LocalCredentialStore


DEMO_PASSWORD = "EKPAthon-Demo-2026!"
DEMO_USERS = (
    ("demo_child", "Δοκιμαστικός μαθητής 1", "5_14", "medium", 0, 1, 0, "supportive", "learner", "free"),
    ("demo_teen", "Δοκιμαστικός μαθητής 2", "15_17", "large", 1, 1, 0, "detailed", "learner", "premium"),
    ("demo_adult", "Δοκιμαστικός χρήστης 3", "18_plus", "medium", 0, 1, 1, "brief", "learner", "premium"),
    ("demo_therapist", "Δοκιμαστικός επαγγελματίας", "18_plus", "medium", 0, 1, 0, "detailed", "therapist", "therapist"),
    ("demo_representative", "Δοκιμαστικός εκπρόσωπος", "18_plus", "large", 1, 1, 0, "supportive", "learner", "free"),
    ("demo_sponsored", "Δοκιμαστικός πελάτης λογοθεραπευτή", "18_plus", "medium", 0, 1, 0, "supportive", "learner", "free"),
    ("demo_clinic_admin", "Δοκιμαστικό κέντρο λογοθεραπείας", "18_plus", "medium", 0, 1, 0, "detailed", "org_admin", "free"),
)


def demo_id(name: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"ekpathon-local-demo:{name}"))


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def iso(value: datetime) -> str:
    return value.isoformat(timespec="seconds").replace("+00:00", "Z")


def seed() -> dict[str, int]:
    initialize_database()
    credential_store = LocalCredentialStore()
    for username, *_ in DEMO_USERS:
        credential_store.set_password(demo_id(username), DEMO_PASSWORD)

    now = now_utc()
    users = {username: demo_id(username) for username, *_ in DEMO_USERS}
    organization_id = demo_id("demo_speech_clinic")
    inserted_sessions = 0

    with db_session() as connection:
        for username, display, age, text_size, contrast, captions, reduced_motion, feedback, role, plan in DEMO_USERS:
            user_id = users[username]
            connection.execute(
                "INSERT OR IGNORE INTO users(id, login_name, display_name, age_band, locale, timezone, "
                "target_language, text_size, high_contrast, captions_enabled, reduced_motion, feedback_style) "
                "VALUES (?, ?, ?, ?, 'el-GR', 'Europe/Athens', 'el', ?, ?, ?, ?, ?)",
                (user_id, username, display, age, text_size, contrast, captions, reduced_motion, feedback),
            )
            connection.execute(
                "INSERT OR IGNORE INTO local_credentials(user_id, credential_ref) VALUES (?, ?)",
                (user_id, user_id),
            )
            connection.execute(
                "INSERT OR IGNORE INTO user_roles(user_id, role_code) VALUES (?, ?)",
                (user_id, role),
            )
            price = connection.execute(
                "SELECT id FROM subscription_prices WHERE plan_code = ? AND valid_from <= ? "
                "AND (valid_until IS NULL OR valid_until > ?) ORDER BY valid_from DESC LIMIT 1",
                (plan, iso(now), iso(now)),
            ).fetchone()
            active = connection.execute(
                "SELECT id, plan_code FROM subscriptions WHERE user_id = ? "
                "AND status IN ('trialing', 'active', 'past_due', 'paused') "
                "ORDER BY created_at DESC LIMIT 1",
                (user_id,),
            ).fetchone()
            if active and active["plan_code"] != plan:
                connection.execute(
                    "UPDATE subscriptions SET status = 'canceled', updated_at = ? WHERE id = ?",
                    (iso(now), active["id"]),
                )
                active = None
            if not active:
                connection.execute(
                    "INSERT INTO subscriptions(id, plan_code, user_id, price_id, status, billing_provider) "
                    "VALUES (?, ?, ?, ?, 'active', 'local_demo')",
                    (demo_id(f"subscription:{username}"), plan, user_id, price["id"] if price else None),
                )

        # A representative link is deliberately pending and grants no access.
        connection.execute(
            "INSERT OR IGNORE INTO legal_representative_links(id, child_user_id, representative_user_id, "
            "status, can_manage_consents, can_view_progress) VALUES (?, ?, ?, 'pending', 0, 0)",
            (demo_id("representative_link"), users["demo_child"], users["demo_representative"]),
        )

        connection.execute(
            "INSERT OR IGNORE INTO organizations(id, display_name, created_by) VALUES (?, ?, ?)",
            (organization_id, "Δοκιμαστικό Κέντρο Λογοθεραπείας", users["demo_clinic_admin"]),
        )
        connection.execute(
            "INSERT OR IGNORE INTO organization_memberships(organization_id, user_id, membership_role, status) "
            "VALUES (?, ?, 'owner', 'active')",
            (organization_id, users["demo_clinic_admin"]),
        )
        connection.execute(
            "INSERT OR IGNORE INTO user_roles(user_id, role_code) VALUES (?, 'org_admin')",
            (users["demo_clinic_admin"],),
        )
        clinic_price = connection.execute(
            "SELECT id FROM subscription_prices WHERE plan_code = 'clinic' AND valid_from <= ? "
            "AND (valid_until IS NULL OR valid_until > ?) ORDER BY valid_from DESC LIMIT 1",
            (iso(now), iso(now)),
        ).fetchone()
        if not connection.execute(
            "SELECT 1 FROM subscriptions WHERE organization_id = ? "
            "AND status IN ('trialing', 'active', 'past_due', 'paused')",
            (organization_id,),
        ).fetchone():
            connection.execute(
                "INSERT INTO subscriptions(id, plan_code, organization_id, price_id, status, billing_provider) "
                "VALUES (?, 'clinic', ?, ?, 'active', 'local_demo')",
                (demo_id("subscription:demo_speech_clinic"), organization_id,
                 clinic_price["id"] if clinic_price else None),
            )

        # Keep a pending example to test consent-gated invitations separately.
        connection.execute(
            "INSERT OR IGNORE INTO therapist_client_links(id, therapist_user_id, client_user_id, "
            "organization_id, status, scope_code) VALUES (?, ?, ?, ?, 'pending', 'progress_summary')",
            (demo_id("therapist_client_link"), users["demo_therapist"], users["demo_adult"], organization_id),
        )

        # Synthetic opted-in client: free personal plan, active therapist link,
        # and explicit demo consent. This exercises sponsored premium access.
        consented_at = iso(now)
        connection.execute(
            "INSERT OR IGNORE INTO consent_events(id, user_id, purpose_code, action, notice_version, "
            "lawful_basis_code, occurred_at, source) "
            "VALUES (?, ?, 'therapist_sharing', 'granted', 'demo-v1', 'consent', ?, 'synthetic_demo')",
            (demo_id("consent:sponsored-client"), users["demo_sponsored"], consented_at),
        )
        connection.execute(
            "INSERT OR IGNORE INTO therapist_client_links(id, therapist_user_id, client_user_id, "
            "organization_id, status, client_approved_at, scope_code) "
            "VALUES (?, ?, ?, NULL, 'active', ?, 'progress_summary')",
            (demo_id("therapist_client_link:sponsored"), users["demo_therapist"],
             users["demo_sponsored"], consented_at),
        )

        # Seed today's local free-tier usage so the meter can be previewed.
        # Use the machine's local date; demo users are configured for Europe/Athens.
        local_today = now.astimezone().date().isoformat()
        for number in range(1, 3):
            connection.execute(
                "INSERT OR IGNORE INTO daily_lesson_usage(user_id, local_date, session_id, mode) "
                "VALUES (?, ?, ?, 'companion')",
                (users["demo_child"], local_today, f"demo-free-{number}"),
            )

        sessions = (
            ("demo_child", "forbidden_word", "circumlocution", 6, 1, "completed", 2),
            ("demo_child", "storytelling", "narrative", 5, 0, "completed", 5),
            ("demo_child", "daily_life_simulator", "pragmatics", 3, 2, "started", 1),
            ("demo_teen", "defend_your_idea", "argumentation", 8, 0, "completed", 1),
            ("demo_teen", "forbidden_word", "word_retrieval", 7, 1, "completed", 3),
            ("demo_adult", "storytelling", "narrative", 9, 1, "completed", 4),
        )
        affected_users: set[tuple[str, str]] = set()
        for index, (username, game, skill, duration, hints, state, days_ago) in enumerate(sessions, start=1):
            session_id = demo_id(f"session:{index}")
            started = now - timedelta(days=days_ago)
            completed = iso(started + timedelta(minutes=duration)) if state == "completed" else None
            result = connection.execute(
                "INSERT OR IGNORE INTO practice_sessions(id, user_id, idempotency_key, game_code, skill_code, "
                "language_code, started_at, completed_at, duration_seconds, hints_used, completion_status, score) "
                "VALUES (?, ?, ?, ?, ?, 'el', ?, ?, ?, ?, ?, NULL)",
                (session_id, users[username], demo_id(f"idempotency:{index}"), game, skill,
                 iso(started), completed, duration * 60, hints, state),
            )
            if result.rowcount:
                inserted_sessions += 1
                affected_users.add((username, skill))
                if state == "completed":
                    connection.execute(
                        "INSERT OR IGNORE INTO xp_ledger(id, user_id, amount, reason_code, practice_session_id) "
                        "VALUES (?, ?, 10, 'demo_practice_completed', ?)",
                        (demo_id(f"xp:{index}"), users[username], session_id),
                    )

        for username, skill in affected_users:
            row = connection.execute(
                "SELECT count(*) AS attempts, sum(CASE WHEN completion_status='completed' THEN 1 ELSE 0 END) AS done, "
                "max(started_at) AS last_time FROM practice_sessions WHERE user_id = ? AND skill_code = ?",
                (users[username], skill),
            ).fetchone()
            connection.execute(
                "INSERT INTO user_skill_progress(user_id, skill_code, attempts_count, completed_count, "
                "average_score, last_practiced_at) VALUES (?, ?, ?, ?, NULL, ?) "
                "ON CONFLICT(user_id, skill_code) DO UPDATE SET attempts_count=excluded.attempts_count, "
                "completed_count=excluded.completed_count, average_score=NULL, last_practiced_at=excluded.last_practiced_at",
                (users[username], skill, row["attempts"], row["done"] or 0, row["last_time"]),
            )

        goals = (
            ("demo_child", "word_retrieval", "practice_word_descriptions"),
            ("demo_teen", "argumentation", "give_reasons_and_examples"),
            ("demo_adult", "narrative", "organize_a_short_story"),
        )
        for username, skill, goal_code in goals:
            connection.execute(
                "INSERT OR IGNORE INTO user_goals(id, user_id, skill_code, goal_code) VALUES (?, ?, ?, ?)",
                (demo_id(f"goal:{username}"), users[username], skill, goal_code),
            )

        quests = (
            ("demo_daily_words", "Περιέγραψε τρεις λέξεις", "circumlocution", 10),
            ("demo_story_steps", "Βάλε μια ιστορία σε σειρά", "narrative", 10),
            ("demo_give_reason", "Δώσε έναν λόγο και παράδειγμα", "argumentation", 10),
        )
        for code, title, skill, reward in quests:
            connection.execute(
                "INSERT OR IGNORE INTO quest_catalog(quest_code, display_name, skill_code, xp_reward) VALUES (?, ?, ?, ?)",
                (code, title, skill, reward),
            )
        today = now.date().isoformat()
        connection.execute(
            "INSERT OR IGNORE INTO user_quests(id, user_id, quest_code, quest_date, status, completed_at) "
            "VALUES (?, ?, 'demo_daily_words', ?, 'completed', ?)",
            (demo_id("quest-child"), users["demo_child"], today, iso(now)),
        )
        connection.execute(
            "INSERT OR IGNORE INTO user_quests(id, user_id, quest_code, quest_date, status) "
            "VALUES (?, ?, 'demo_story_steps', ?, 'assigned')",
            (demo_id("quest-teen"), users["demo_teen"], today),
        )

        badges = (
            ("demo_first_steps", "Πρώτα βήματα", "Ολοκλήρωσε την πρώτη δοκιμαστική άσκηση."),
            ("demo_story_builder", "Αφηγητής", "Δοκίμασε άσκηση αφηγηματικής οργάνωσης."),
            ("demo_reason_giver", "Υπερασπιστής ιδέας", "Δοκίμασε άσκηση επιχειρηματολογίας."),
        )
        for code, title, description in badges:
            connection.execute(
                "INSERT OR IGNORE INTO badge_catalog(badge_code, display_name, description) VALUES (?, ?, ?)",
                (code, title, description),
            )
        for username, code in (("demo_child", "demo_first_steps"),
                               ("demo_adult", "demo_story_builder"),
                               ("demo_teen", "demo_reason_giver")):
            connection.execute(
                "INSERT OR IGNORE INTO user_badges(user_id, badge_code) VALUES (?, ?)",
                (users[username], code),
            )

    return {"users": len(DEMO_USERS), "organizations": 1, "sample_sessions_added": inserted_sessions,
            "account_types": 5}


if __name__ == "__main__":
    counts = seed()
    print("Created/refreshed synthetic local demo data:")
    for name, count in counts.items():
        print(f"  {name}: {count}")
    print(f"Demo login: demo_child / {DEMO_PASSWORD}")
    print(f"The same demo password is used for the other demo accounts.")
