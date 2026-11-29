"""Dependency-free accessibility and request-feature regression checks."""
from html.parser import HTMLParser
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parent
HTML = (ROOT / "index.html").read_text(encoding="utf-8")
CSS = (ROOT / "styles.css").read_text(encoding="utf-8")
JS = (ROOT / "app.js").read_text(encoding="utf-8")
SERVER = (ROOT / "server.py").read_text(encoding="utf-8")


class DocParser(HTMLParser):
    VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack, self.ids, self.images, self.buttons, self.controls = [], [], [], [], []
        self.main_count = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        ancestors = tuple(self.stack)
        if attrs.get("id"):
            self.ids.append(attrs["id"])
        if tag == "main":
            self.main_count += 1
        if tag == "img":
            self.images.append(attrs)
        if tag == "button":
            self.buttons.append([attrs, ""])
            self.stack.append(tag)
        elif tag in {"input", "select", "textarea"}:
            self.controls.append((tag, attrs, "label" in ancestors))
        elif tag not in self.VOID:
            self.stack.append(tag)

    def handle_data(self, data):
        if self.buttons and "button" in self.stack:
            self.buttons[-1][1] += data

    def handle_endtag(self, tag):
        if tag in self.VOID:
            return
        if tag in self.stack:
            while self.stack:
                if self.stack.pop() == tag:
                    break


def contrast_ratio(foreground, background):
    def luminance(color):
        channels = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
        linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
        return sum(weight * channel for weight, channel in zip((0.2126, 0.7152, 0.0722), linear))
    light, dark = sorted((luminance(foreground), luminance(background)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


class AccessibilityRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.doc = DocParser()
        cls.doc.feed(HTML)
        cls.doc.close()

    def test_single_main_landmark_and_unique_ids(self):
        self.assertEqual(self.doc.main_count, 1)
        self.assertEqual(self.doc.stack, [], f"Unclosed elements: {self.doc.stack}")
        duplicates = sorted({item for item in self.doc.ids if self.doc.ids.count(item) > 1})
        self.assertEqual(duplicates, [], f"Duplicate IDs: {duplicates}")

    def test_image_alt_and_static_button_names(self):
        self.assertEqual([img.get("src") for img in self.doc.images if "alt" not in img], [])
        unnamed = [attrs.get("id") or attrs for attrs, text in self.doc.buttons if not (attrs.get("aria-label") or attrs.get("aria-labelledby") or text.strip() or attrs.get("title"))]
        self.assertEqual(unnamed, [], f"Unnamed buttons: {unnamed}")

    def test_form_controls_have_labels_or_accessible_names(self):
        label_ids = set(re.findall(r'<label[^>]*for="([^"]+)"', HTML))
        missing = []
        for tag, attrs, nested in self.doc.controls:
            if attrs.get("type") == "hidden":
                continue
            if not (attrs.get("aria-label") or attrs.get("aria-labelledby") or nested or attrs.get("id") in label_ids):
                missing.append(attrs.get("id") or tag)
        self.assertEqual(missing, [], f"Unlabeled fields: {missing}")

    def test_no_misdeclared_radio_or_tab_widgets(self):
        self.assertNotIn('role="tablist"', HTML)
        self.assertNotIn('role="radiogroup"', HTML)
        self.assertIn('role="group" aria-label="Τύπος λογαριασμού"', HTML)
        self.assertIn('role="dialog" aria-modal="true" aria-labelledby="game-rules-title"', HTML)
        self.assertIn("element.closest('[hidden], [inert], [aria-hidden=\"true\"]')", JS)

    def test_focus_motion_forced_color_and_48px_targets(self):
        for required in (":focus-visible", "min-inline-size: 48px", "min-block-size: 48px", "@media (prefers-reduced-motion: reduce)", "@media (prefers-contrast: more)", "@media (forced-colors: active)"):
            self.assertIn(required, CSS)
        self.assertIn("event.key !== 'Tab'", JS)
        self.assertIn("stopImmediatePropagation()", JS)
        self.assertIn("min-width:56px;min-height:56px", CSS)
        self.assertIn("top: 50%", CSS)
        self.assertIn("translateY(-50%)", CSS)
        self.assertNotIn("syncAccessibilityStatusMarkers", JS)

    def test_core_color_pairs_meet_wcag_aa(self):
        pairs = (("#321624", "#f3f8ea"), ("#5b4255", "#fbfdf6"), ("#6b5f6b", "#f3f8ea"), ("#ffffff", "#477a1f"), ("#ffffff", "#321624"))
        for foreground, background in pairs:
            self.assertGreaterEqual(contrast_ratio(foreground, background), 4.5, f"{foreground} on {background}")

    def test_rules_popup_covers_all_game_cards(self):
        game_ids = set(re.findall(r'data-game-id="([^"]+)"', HTML))
        section = re.search(r"const GAME_RULES = \{(.*?)\n  \};", JS, re.S)
        self.assertIsNotNone(section)
        rule_ids = set(re.findall(r"^\s{4}([a-z_]+): \[", section.group(1), re.M))
        self.assertEqual(game_ids, rule_ids)
        self.assertIn("verbloom_game_rules_seen_", JS)
        self.assertIn('id="btn-game-rules-start"', HTML)

    def test_onboarding_has_three_personalization_questions(self):
        section = re.search(r"const onboardingQuestions = \[(.*?)\n  \];", JS, re.S)
        self.assertIsNotNone(section)
        self.assertEqual(len(re.findall(r"\{ prompt:", section.group(1))), 3)
        self.assertIn("practice_profile", JS)
        self.assertIn("trainingSettings.challenge = profile.challenge", JS)

    def test_chat_reply_detail_has_auto_mapping_and_manual_context(self):
        self.assertIn("responseDetail", JS)
        self.assertIn("response_detail: trainingSettings.responseDetail", JS)
        self.assertIn('{"gentle": "brief", "balanced": "balanced", "advanced": "detailed"}[challenge_level]', SERVER)
        self.assertIn('"brief", "balanced", "detailed"', SERVER)

    def test_daily_time_rounds_to_one_unit_and_model_chip_is_gone(self):
        self.assertIn("const roundedSeconds = Math.round(seconds)", JS)
        self.assertIn("Math.round(roundedSeconds / 60)", JS)
        self.assertNotIn('Μοντέλο <strong>Τοπική ΤΝ</strong>', HTML)

    def test_speech_transcript_exists_and_no_uncaptioned_media_players(self):
        self.assertIn('id="game-transcript"', HTML)
        self.assertIn('id="game-transcript-help"', HTML)
        self.assertNotRegex(HTML, r"<(?:audio|video)\b")

    def test_symbols_setting_marks_only_off_switches(self):
        self.assertIn('body.a11y-status-shapes .ios-switch:not(:checked)::after', CSS)
        self.assertIn('content: "×"', CSS)
        self.assertIn('body.a11y-status-shapes .ios-switch:checked::after { content: ""; }', CSS)
        self.assertNotIn("a11y-state-marker", JS + CSS)
        self.assertNotIn(".is-selected::before", CSS)
        self.assertNotIn("option-check", JS + CSS)

    def test_verbloom_collection_cards_wrap_inside_their_boxes(self):
        self.assertIn(".game-cosmetics { display: grid", CSS)
        self.assertIn(".game-cosmetic { box-sizing: border-box", CSS)
        self.assertIn("overflow-wrap: anywhere", CSS)

    def test_accessibility_palettes_and_challenge_are_real_dropdowns(self):
        for scheme in ("standard", "protanopia", "deuteranopia", "tritanopia", "grayscale"):
            self.assertIn(f'<option value="{scheme}">', HTML)
        self.assertIn('id="setting-challenge" data-training-setting="challenge"', HTML)
        self.assertIn("a11y-color-${scheme}", JS)
        self.assertIn("a11y-color-tritanopia", CSS)

    def test_voice_chat_preserves_raw_transcript_and_requires_explicit_send(self):
        self.assertIn("rec.processLocally = true", JS)
        self.assertIn("Απομαγνητοφώνηση:", JS)
        self.assertIn('id="btn-chat-use-correction"', HTML)
        self.assertNotIn("sendButton.click();", JS)

    def test_hub_xp_combines_game_and_chat_progress(self):
        self.assertIn("Number(localTrainingReport.xp || 0) + Number(gameProgress?.total_xp || 0)", JS)
        self.assertIn("renderHubXP();", JS)

    def test_ekpathon_rephrasing_example_has_deterministic_feedback(self):
        self.assertIn("_is_ekpathon_win_goal(message)", SERVER)
        self.assertIn('"εκπαθον"', SERVER)
        self.assertIn('"ekpathon"', SERVER)
        self.assertIn("Κατάλαβα απόλυτα, θέλεις να κερδίσεις στο EKPAthon.", SERVER)
        self.assertIn("Θέλω να κερδίσω στο EKPAthon.", SERVER)
        self.assertIn('"thinking_delay_ms": 900', SERVER)
        self.assertIn("window.setTimeout(resolve, delay)", JS)


if __name__ == "__main__":
    unittest.main()
