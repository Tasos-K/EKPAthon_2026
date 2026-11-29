from __future__ import annotations

from collections import Counter
from dataclasses import asdict
from datetime import datetime
import json
from pathlib import Path
from typing import Any

import shematics as sh


class Engine:
    def __init__(self, plugin: sh.PluginProtocol) -> None:
        self.plugin = plugin
        self.history: list[sh.Results] = []
        self._active_item_id: str | None = None
        self._current_step: int = 0
        self._active_exercise: sh.Exercise | None = None

    @property
    def active_exercise(self) -> sh.Exercise | None:
        return self._active_exercise

    def start_exercise(self, item_id: str | None = None) -> sh.Exercise:
        self._active_item_id, prompt = self.plugin.start_item(item_id)
        self._current_step = 0
        self._active_exercise = prompt
        return prompt

    def submit_answer(
        self,
        response: sh.UserResponse,
    ) -> tuple[sh.Results | None, sh.Exercise | None]:
        if self._active_item_id is None:
            raise RuntimeError("Δεν υπάρχει ενεργή άσκηση. Κάλεσε πρώτα start_exercise().")

        result, next_prompt = self.plugin.handle_response(
            item_id=self._active_item_id,
            response=response,
            current_step=self._current_step,
        )

        if result is not None:
            self.history.append(result)
            self._active_item_id = None
            self._current_step = 0
            self._active_exercise = None
            return result, None

        self._current_step += 1
        self._active_exercise = next_prompt
        return None, next_prompt

    def get_therapist_stats(self) -> dict[str, Any]:
        total = len(self.history)
        if total == 0:
            return {
                "plugin": self.plugin.plugin_name,
                "total_trials": 0,
                "accuracy_pct": 0.0,
                "avg_reaction_time_sec": 0.0,
                "avg_cues_used": 0.0,
                "error_breakdown": {},
                "recommended_methods": self.plugin.get_recommended_methods(),
            }

        correct = sum(1 for r in self.history if r.is_correct)
        avg_rt = sum(r.reaction_time_sec for r in self.history) / total
        avg_cues = sum(r.cues_used for r in self.history) / total
        errors = Counter[str](r.error_category for r in self.history if not r.is_correct)

        return {
            "plugin": self.plugin.plugin_name,
            "total_trials": total,
            "accuracy_pct": round((correct / total) * 100.0, 1),
            "avg_reaction_time_sec": round(avg_rt, 2),
            "avg_cues_used": round(avg_cues, 2),
            "error_breakdown": dict[str, int](errors),
            "recommended_methods": self.plugin.get_recommended_methods(),
        }

    def get_detailed_report(self) -> dict[str, Any]:
        """Πλήρες πακέτο για το UI (Hub χρήστη + Πίνακας Λογοθεραπευτή)."""
        stats = self.get_therapist_stats()
        xp = sum(25 if r.is_correct else 10 for r in self.history)
        level = max(1, (xp // 100) + 1)

        trials = []
        for r in self.history:
            item = asdict(r)
            item["timestamp"] = r.timestamp.isoformat()
            trials.append(item)

        return {
            "stats": stats,
            "xp": xp,
            "level": level,
            "correct_count": sum(1 for r in self.history if r.is_correct),
            "trials": trials,
        }

    def reset(self) -> None:
        self.history.clear()
        self._active_item_id = None
        self._current_step = 0
        self._active_exercise = None

    def save_history(self, path: str | Path) -> None:
        data = []
        for r in self.history:
            row = asdict(r)
            row["timestamp"] = r.timestamp.isoformat()
            data.append(row)
        Path(path).write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def load_history(self, path: str | Path) -> None:
        file_path = Path(path)
        if not file_path.exists():
            return
        try:
            raw_list = json.loads(file_path.read_text(encoding="utf-8"))
            self.history = []
            for row in raw_list:
                row["timestamp"] = datetime.fromisoformat(row["timestamp"])
                res = sh.Results(**row)
                self.history.append(res)
                if not res.is_correct and hasattr(self.plugin, "_record_error"):
                    bd = (
                        "semantic"
                        if res.error_category == "semantic_paraphasia"
                        else (
                            "phonological"
                            if res.error_category in ("phonemic_paraphasia", "circumlocution")
                            else "none"
                        )
                    )
                    self.plugin._record_error(res.error_category, bd)
        except Exception as exc:
            print(f"⚠️ Αδυναμία φόρτωσης ιστορικού: {exc}", flush=True)