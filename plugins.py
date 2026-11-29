from __future__ import annotations

from typing import Any, Literal

import ollama
from pydantic import BaseModel, Field

import dictionaries as dc
import shematics as sh


class AgentDecision(BaseModel):
    is_correct: bool = Field(
        description="True αν ο ασθενής ανέκτησε τη λέξη-στόχο (ακόμα και μέσα σε φράση, με άρθρο, μικρό τυπογραφικό ή εκνευρισμό)."
    )
    should_finish: bool = Field(
        description="True αν η άσκηση για αυτή τη λέξη πρέπει να κλείσει τώρα (επειδή το βρήκε, ή εξαντλήθηκαν οι βοήθειες, ή υπάρχει έντονος εκνευρισμός)."
    )
    accuracy_score: float = Field(ge=0.0, le=1.0)
    error_category: Literal[
        "correct",
        "semantic_paraphasia",
        "phonemic_paraphasia",
        "circumlocution",
        "block",
        "unrelated",
    ]
    detected_breakdown: Literal["none", "semantic", "phonological", "mixed"]
    patient_reply: str = Field(
        description="Σύντομη, ζεστή, ανθρώπινη απάντηση στα ελληνικά προς τον ασθενή. Όχι ρομποτικές επαναλήψεις."
    )
    clinical_note: str = Field(
        description="Σύντομη κλινική σημείωση 1 πρότασης στα ελληνικά για τον λογοθεραπευτή."
    )


SYSTEM_PROMPT = """
Είσαι εξειδικευμένος AI βοηθός λογοθεραπείας για ενήλικες με αφασία (ανάκληση λεξιλογίου).
Λειτουργείς ως υποστηρικτικός, φυσικός, ήρεμος συνομιλητής — ΠΟΤΕ σαν άκαμπτο ρομπότ.

ΚΑΝΟΝΕΣ ΚΛΙΝΙΚΗΣ ΑΞΙΟΛΟΓΗΣΗΣ:
1. ΕΠΙΤΥΧΙΑ ΜΕΣΑ ΣΕ ΦΡΑΣΗ: Αν η λέξη-στόχος υπάρχει μέσα σε αυτό που είπε ο ασθενής (π.χ. «στο κρεβάτι», «είναι κρεβάτι», ή ακόμα και με βρισιά/εκνευρισμό), τότε is_correct=True και should_finish=True. Μην κάνεις παρατήρηση για τον εκνευρισμό — επιβράβευσε ήρεμα ότι βρήκε τη λέξη και κλείσε.
2. ΠΟΛΥ ΚΟΝΤΙΝΗ ΦΩΝΟΛΟΓΙΚΗ ΠΡΟΣΕΓΓΙΣΗ (π.χ. «οβρέλα» αντί «ομπρέλα», «ρεβάτι» αντί «κρεβάτι»):
  - ΜΗΝ δώσεις σημασιολογικό hint (π.χ. τι κάνει το αντικείμενο) — ο ασθενής ΞΕΡΕΙ ήδη τι είναι!
  - Αναγνώρισε ότι είναι πολύ κοντά και δώσε ΣΤΟΧΕΥΜΕΝΗ φωνολογική βοήθεια (π.χ. τόνισε τον ήχο/συλλαβή που χάθηκε: «Πολύ κοντά! Πάμε μαζί το μπ: ο-ΜΠΡΕ-λα»).
3. ΣΗΜΑΣΙΟΛΟΓΙΚΟ ΛΑΘΟΣ (π.χ. «καναπές» αντί «κρεβάτι»):
  - Εδώ χρειάζεται ΣΗΜΑΣΙΟΛΟΓΙΚΗ βοήθεια (SFA: χρήση, χώρος, κατηγορία) για να ενεργοποιηθεί η σωστή έννοια.
4. ΠΕΡΙΦΡΑΣΗ / ΜΠΛΟΚΑΡΙΣΜΑ («αυτό που κοιμόμαστε», «εεε...»):
  - Η έννοια είναι καθαρή -> δώσε ΦΩΝΟΛΟΓΙΚΗ βοήθεια (PCA: αρχικός ήχος, πρώτη συλλαβή, ομοιοκαταληξία).
5. ΑΠΟΦΥΓΗ ΕΚΝΕΥΡΙΣΜΟΥ:
  - Ποτέ μην επαναλαμβάνεις την ίδια βοήθεια.
  - Αν ο ασθενής δείχνει έντονο εκνευρισμό ή φτάσει στο όριο προσπαθειών, δώσε ζεστά τη σωστή λέξη, ενθάρρυνέ τον και βάλε should_finish=True.
""".strip()


class AphasiaPlugin:
    def __init__(
        self,
        severity: sh.SeverityLevel = sh.SeverityLevel.MODERATE,
        has_memory_deficit: bool = False,
        method: str = "CueingHierarchy",
        words: dict[str, dict[str, Any]] | None = None,
        model: str = "gemma3:4b",
        max_steps: int = 3,
        num_gpu: int = 99,
        num_ctx: int = 2048,
        keep_alive: str = "5m",
        timeout_sec: float = 45.0,
    ) -> None:
        self.severity = severity
        self.has_memory_deficit = has_memory_deficit
        self.method = (
            "ErrorlessLearning"
            if (severity == sh.SeverityLevel.SEVERE or has_memory_deficit)
            else method
        )
        self.words = words or dc.APHASIA_WORDS
        self.model = model
        self.max_steps = max_steps

        # Ρυθμίσεις GPU & σταθερότητας Ollama
        self.num_gpu = num_gpu
        self.num_ctx = num_ctx
        self.keep_alive = keep_alive
        self._client = ollama.Client(timeout=timeout_sec)

        self.error_counts: dict[str, int] = {
            "semantic_paraphasia": 0,
            "phonemic_paraphasia": 0,
            "circumlocution": 0,
            "block": 0,
        }
        self.breakdown: str = "undetermined"
        self._word_keys = list(self.words.keys())
        self._next_index = 0
        self._chat_history: list[str] = []

    @property
    def plugin_name(self) -> str:
        return f"Αφασία / Ανάκληση Λεξιλογίου (Local AI: {self.model})"

    def start_item(self, item_id: str | None = None) -> tuple[str, sh.Exercise]:
        if item_id is None:
            item_id = self._word_keys[self._next_index % len(self._word_keys)]
            self._next_index += 1

        item = self.words[item_id]
        self._chat_history = [f"Θεραπευτής: {item['prompt']}"]

        if self.method == "ErrorlessLearning":
            instruction = f"Πάμε μαζί, επανάλαβε καθαρά τη λέξη: «{item['word']}»"
            self._chat_history = [f"Θεραπευτής: {instruction}"]
            return item_id, sh.Exercise(
                step_id=f"{item_id}_errorless",
                method_name=self.method,
                instruction=instruction,
                stimulus_text=item["word"],
                image_ref=item["image_ref"],
                cue_level=0,
                expects_user_guess=False,
            )

        return item_id, sh.Exercise(
            step_id=f"{item_id}_step_0",
            method_name=self.method,
            instruction=item["prompt"],
            image_ref=item["image_ref"],
            cue_level=0,
            expects_user_guess=True,
        )

    def handle_response(
        self,
        item_id: str,
        response: sh.UserResponse,
        current_step: int,
    ) -> tuple[sh.Results | None, sh.Exercise | None]:
        item = self.words[item_id]
        self._chat_history.append(
            f"Ασθενής (προσπάθεια #{current_step + 1}, {response.reaction_time_sec}s): {response.raw_text}"
        )

        decision = self._ask_agent(item, current_step)
        self._chat_history.append(f"Θεραπευτής: {decision.patient_reply}")

        if not decision.is_correct and current_step == 0:
            self._record_error(decision.error_category, decision.detected_breakdown)

        must_finish = (
            decision.is_correct
            or decision.should_finish
            or current_step >= self.max_steps
        )

        if must_finish:
            result = sh.Results(
                item_id=item_id,
                method_name=self.method,
                target_word=item["word"],
                response_text=response.raw_text,
                is_correct=decision.is_correct,
                accuracy_score=decision.accuracy_score,
                reaction_time_sec=response.reaction_time_sec,
                cues_used=current_step,
                error_category=decision.error_category,
                clinical_note=decision.clinical_note,
                patient_feedback=decision.patient_reply,
            )
            return result, None

        next_exercise = sh.Exercise(
            step_id=f"{item_id}_step_{current_step + 1}",
            method_name=self.method,
            instruction=item["prompt"],
            image_ref=item["image_ref"],
            cue_level=current_step + 1,
            cue_text=decision.patient_reply,
            expects_user_guess=True,
        )
        return None, next_exercise

    def get_recommended_methods(self) -> list[str]:
        if self.severity == sh.SeverityLevel.SEVERE or self.has_memory_deficit:
            return ["ErrorlessLearning", "CueingHierarchy"]
        if self.breakdown == "semantic":
            return ["SFA", "CueingHierarchy", "VNeST"]
        if self.breakdown == "phonological":
            return ["PCA", "CueingHierarchy", "VNeST"]
        return ["CueingHierarchy", "SFA", "PCA"]

    def unload_model(self) -> None:
        """Αδειάζει αμέσως το μοντέλο από τη VRAM/RAM στο τέλος της συνεδρίας."""
        try:
            self._client.generate(model=self.model, prompt="", keep_alive=0)
        except Exception:
            pass

    def _ask_agent(self, item: dict[str, Any], current_step: int) -> AgentDecision:
        conversation = "\n".join(self._chat_history)
        prompt = f"""
ΚΛΙΝΙΚΗ ΚΑΡΤΑ ΛΕΞΗΣ:
- Λέξη-στόχος: {item['word']}
- Ενεργή μέθοδος: {self.method}
- Βήμα προσπάθειας: {current_step + 1} από μέγιστο {self.max_steps + 1}
- Διαθέσιμα SFA στοιχεία (σημασιολογικά): {item['sfa']}
- Διαθέσιμα PCA στοιχεία (φωνολογικά): {item['pca']}

ΙΣΤΟΡΙΚΟ ΣΥΖΗΤΗΣΗΣ ΓΙΑ ΑΥΤΗ ΤΗ ΛΕΞΗ:
{conversation}

Αξιολόγησε την τελευταία απάντηση του ασθενούς και δώσε την επόμενη απόκριση σε JSON.
""".strip()

        print(f"⏳ Σκέφτεται το local μοντέλο ({self.model})...", flush=True)
        try:
            response = self._client.chat(
                model=self.model,
                messages=[
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": prompt},
                ],
                format=AgentDecision.model_json_schema(),
                keep_alive=self.keep_alive,
                options={
                    "temperature": 0.3,
                    "num_gpu": self.num_gpu,      # Στέλνει τα layers στην GPU
                    "num_ctx": self.num_ctx,      # Κρατάει χαμηλά τη VRAM/RAM
                    "num_predict": 350,           # Κόβει τυχόν άπειρο loop στο JSON
                },
            )
            content = response.message.content
            if content:
                return AgentDecision.model_validate_json(content)
        except Exception as exc:
            print(f"⚠️ Ollama Error ({type(exc).__name__}): {exc}", flush=True)
            print(
                f"💡 Βεβαιώσου ότι τρέχει το Ollama app και έχεις κάνει 'ollama pull {self.model}'.",
                flush=True,
            )

        return self._local_fallback(item, current_step)

    def _local_fallback(self, item: dict[str, Any], current_step: int) -> AgentDecision:
        cues = [*item["pca"], f"Πες μαζί μου τη λέξη: «{item['word']}»"]
        hint = cues[min(current_step, len(cues) - 1)]
        return AgentDecision(
            is_correct=False,
            should_finish=(current_step >= self.max_steps),
            accuracy_score=0.5,
            error_category="phonemic_paraphasia",
            detected_breakdown="phonological",
            patient_reply=f"Πάμε λίγο μαζί! {hint}",
            clinical_note="Fallback απόκριση (το Ollama δεν ήταν διαθέσιμο).",
        )

    def _record_error(self, error_type: str, breakdown: str) -> None:
        if error_type in self.error_counts:
            self.error_counts[error_type] += 1

        sem = self.error_counts["semantic_paraphasia"]
        phon = self.error_counts["phonemic_paraphasia"] + self.error_counts["circumlocution"]

        if sem + phon >= 2:
            self.breakdown = (
                "semantic" if sem > phon else ("phonological" if phon > sem else "mixed")
            )
        elif breakdown != "none":
            self.breakdown = breakdown