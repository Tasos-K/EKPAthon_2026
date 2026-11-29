from __future__ import annotations
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import Any, Protocol, runtime_checkable


class SeverityLevel(str, Enum):
    MILD = "mild"
    MODERATE = "moderate"
    SEVERE = "severe"


@dataclass(frozen=True)
class Exercise:
    step_id: str
    method_name: str
    instruction: str
    stimulus_text: str | None = None
    image_ref: str | None = None
    cue_level: int = 0
    cue_text: str | None = None
    expects_user_guess: bool = True  # False στο Errorless Learning
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass(frozen=True)
class UserResponse:
    raw_text: str
    reaction_time_sec: float
    cues_used: int = 0
    timestamp: datetime = field(default_factory=datetime.now)


@dataclass(frozen=True)
class Results:
    item_id: str
    method_name: str
    target_word: str
    response_text: str
    is_correct: bool
    accuracy_score: float       # 0.0 - 1.0
    reaction_time_sec: float
    cues_used: int
    error_category: str
    clinical_note: str
    patient_feedback: str
    timestamp: datetime = field(default_factory=datetime.now)


@runtime_checkable
class PluginProtocol(Protocol):
    @property
    def plugin_name(self) -> str:
        ...

    def start_item(self, item_id: str | None = None) -> tuple[str, Exercise]:
        ...

    def handle_response(
        self,
        item_id: str,
        response: UserResponse,
        current_step: int,
    ) -> tuple[Results | None, Exercise | None]:
        ...

    def get_recommended_methods(self) -> list[str]:
        ...