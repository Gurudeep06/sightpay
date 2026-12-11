"""
SightPay Voice Intent Parser (v2)

Supports:
- English, Hindi (Devanagari + Hinglish), and Kannada (Kannada script + Kanglish)
- Conversational commands: "pay money to Steve", "pay amount to Steve", "pay money to a friend",
  "turn on camera to scan any UPI", "check balance", "history", "last transaction"
- Standalone amount extraction ("500", "five hundred rupees") for multi-turn voice flows
- Safe uncertainty handling: never guesses and executes on unclear/ambiguous commands.
"""

import json
import re
from pathlib import Path


CONFIG_PATH = Path(__file__).resolve().parent.parent / "config" / "lang_config.json"


def load_language_config(config_path: Path = CONFIG_PATH) -> dict:
    with config_path.open("r", encoding="utf-8") as f:
        return json.load(f)


class IntentParser:
    def __init__(self, config: dict | None = None):
        self.config = config or load_language_config()
        self.intents = self.config["intents"]
        self.number_words = {
            k.lower(): int(v) for k, v in self.config["number_words"].items()
        }
        self.scale_words = {
            k.lower(): int(v) for k, v in self.config["scale_words"].items()
        }
        self.stop_words = {w.lower() for w in self.config["stop_words"]}
        self.recipient_prepositions = {
            w.lower() for w in self.config["recipient_prepositions"]
        }

    @staticmethod
    def _normalize_digits(text: str) -> str:
        """Convert Devanagari (०-९) and Kannada (೦-೯) numerals to ASCII 0-9."""
        out = []
        for ch in text:
            code = ord(ch)
            if 0x0966 <= code <= 0x096F:
                out.append(str(code - 0x0966))
            elif 0x0CE6 <= code <= 0x0CEF:
                out.append(str(code - 0x0CE6))
            else:
                out.append(ch)
        return "".join(out)

    @classmethod
    def _normalize_text(cls, text: str) -> str:
        cleaned = cls._normalize_digits((text or "").strip().lower())
        cleaned = cleaned.replace("₹", " ").replace("/-", " ").replace(",", "")
        cleaned = re.sub(r"\brs\.?\s*", " ", cleaned)
        cleaned = re.sub(r"[?!;:\"'()\[\]{}]", " ", cleaned)
        # Strip trailing/standalone periods without breaking decimal numbers like 10.50
        cleaned = re.sub(r"(?<!\d)\.|\.(?!\d)", " ", cleaned)
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        return cleaned

    @staticmethod
    def _phrase_matches(text: str, phrase: str) -> bool:
        escaped = re.escape(phrase.lower())
        pattern = rf"(?<!\w){escaped}(?!\w)"
        return re.search(pattern, text, flags=re.UNICODE) is not None

    def extract_amount(self, normalized_text: str) -> tuple[float | None, set[str]]:
        consumed: set[str] = set()

        digit_match = re.search(r"(?<!\w)(-?\d+(?:\.\d+)?)(?!\w)", normalized_text)
        if digit_match:
            raw_num = digit_match.group(1)
            consumed.add(raw_num)
            try:
                return float(raw_num), consumed
            except ValueError:
                pass

        # Fallback for attached currency/suffix like "500rs" or "500rupees"
        attached_match = re.search(r"(-?\d+(?:\.\d+)?)", normalized_text)
        if attached_match:
            raw_num = attached_match.group(1)
            consumed.add(raw_num)
            try:
                return float(raw_num), consumed
            except ValueError:
                pass

        tokens = normalized_text.split()
        best_value = None
        current_total = 0
        current_chunk = 0
        in_number = False
        used_tokens: list[str] = []

        for tok in tokens:
            if tok in self.number_words:
                in_number = True
                current_chunk += self.number_words[tok]
                used_tokens.append(tok)
            elif tok in self.scale_words:
                in_number = True
                scale = self.scale_words[tok]
                if current_chunk == 0:
                    current_chunk = 1
                if scale >= 1000:
                    current_total += current_chunk * scale
                    current_chunk = 0
                else:
                    current_chunk *= scale
                used_tokens.append(tok)
            elif in_number and tok == "and":
                used_tokens.append(tok)
            else:
                if in_number:
                    best_value = current_total + current_chunk
                    break

        if in_number and best_value is None:
            best_value = current_total + current_chunk

        if best_value is not None:
            consumed.update(used_tokens)
            return float(best_value), consumed

        return None, consumed

    def extract_contact(
        self,
        normalized_text: str,
        consumed_tokens: set[str],
        contacts: list[dict] | None = None,
    ) -> str | None:
        # 1. Direct match against saved contacts (name, full_name, UPI, aliases)
        if contacts:
            for contact in contacts:
                candidates = [
                    (contact.get("contact_name") or "").strip(),
                    (contact.get("full_name") or "").strip(),
                ]
                for alias in (contact.get("nickname_aliases") or "").split(","):
                    if alias.strip():
                        candidates.append(alias.strip())
                for cand in candidates:
                    if cand and self._phrase_matches(normalized_text, cand):
                        return contact["contact_name"]

        tokens = normalized_text.split()

        # 2. English pattern: "... to <name>" or "... for <name>"
        for i, tok in enumerate(tokens):
            if tok in ("to", "for") and i + 1 < len(tokens):
                candidate_parts = []
                for nxt in tokens[i + 1 :]:
                    if (
                        nxt in self.stop_words
                        or nxt in consumed_tokens
                        or nxt in self.number_words
                        or nxt in self.scale_words
                        or re.fullmatch(r"-?\d+(?:\.\d+)?", nxt)
                    ):
                        break
                    candidate_parts.append(nxt)
                if candidate_parts:
                    return " ".join(candidate_parts).title()

        # 3. Hindi/Kannada postposition pattern: "<name> ko ..." or "<name> ge ..."
        for i, tok in enumerate(tokens):
            if tok in ("ko", "को", "ge", "ಗೆ") and i > 0:
                prev = tokens[i - 1]
                if (
                    prev not in self.stop_words
                    and prev not in consumed_tokens
                    and not re.fullmatch(r"-?\d+(?:\.\d+)?", prev)
                ):
                    return prev.title()

        # 4. Remaining single clean word
        leftovers = [
            tok
            for tok in tokens
            if tok not in self.stop_words
            and tok not in consumed_tokens
            and tok not in self.number_words
            and tok not in self.scale_words
            and not re.fullmatch(r"-?\d+(?:\.\d+)?", tok)
        ]
        if len(leftovers) == 1:
            return leftovers[0].title()

        return None

    def parse(self, raw_text: str, contacts: list[dict] | None = None) -> dict:
        normalized = self._normalize_text(raw_text)
        extracted_amount, consumed_for_amt = self.extract_amount(normalized) if normalized else (None, set())
        extracted_contact = (
            self.extract_contact(normalized, consumed_for_amt, contacts=contacts)
            if normalized
            else None
        )

        if not normalized:
            return {
                "raw_text": raw_text or "",
                "intent": "unknown",
                "amount": None,
                "contact": None,
                "extracted_amount": None,
                "extracted_contact": None,
                "confidence": 0.0,
                "needs_clarification": True,
                "clarification_prompt": (
                    "I did not hear a command. Try saying 'pay money to Steve', "
                    "'check balance', 'history', or 'turn on camera to scan any UPI'."
                ),
            }

        matched: list[tuple[int, int, str]] = []
        for intent_name, spec in self.intents.items():
            longest_match = 0
            for phrase in spec["phrases"]:
                if self._phrase_matches(normalized, phrase):
                    longest_match = max(longest_match, len(phrase))
            if longest_match > 0:
                matched.append((int(spec["priority"]), longest_match, intent_name))

        if not matched:
            return {
                "raw_text": raw_text,
                "intent": "unknown",
                "amount": None,
                "contact": None,
                "extracted_amount": extracted_amount,
                "extracted_contact": extracted_contact,
                "confidence": 0.0,
                "needs_clarification": True,
                "clarification_prompt": (
                    "Sorry, I was not sure what you meant. Please repeat your command clearly, "
                    "or say 'help' to hear available commands."
                ),
            }

        matched_names = {m[2] for m in matched}
        if "help_me" in matched_names and "help" in matched_names:
            matched = [m for m in matched if m[2] != "help"]
            matched_names.discard("help")

        if "pay_electricity_bill" in matched_names and "send_money" in matched_names:
            matched = [m for m in matched if m[2] != "send_money"]
            matched_names.discard("send_money")

        if "nav_pay" in matched_names and "send_money" in matched_names:
            matched = [m for m in matched if m[2] != "send_money"]
            matched_names.discard("send_money")

        if "count_cash" in matched_names and "scan_qr" in matched_names:
            # Keep "open camera" / "count cash" strictly separate from UPI QR scanning
            matched = [m for m in matched if m[2] != "scan_qr"]
            matched_names.discard("scan_qr")

        if "start_qr_practice" in matched_names and "scan_qr" in matched_names:
            matched = [m for m in matched if m[2] != "scan_qr"]
            matched_names.discard("scan_qr")

        for lang_intent in ("set_language_en", "set_language_hi", "set_language_kn"):
            if lang_intent in matched_names and "change_language" in matched_names:
                matched = [m for m in matched if m[2] != "change_language"]
                matched_names.discard("change_language")

        if "scan_qr" in matched_names and "send_money" in matched_names:
            matched = [m for m in matched if m[2] != "send_money"]
            matched_names.discard("send_money")

        if "send_money" in matched_names and "confirm_no" in matched_names:
            if not any(
                self._phrase_matches(normalized, p)
                for p in ("no", "cancel", "stop", "abort", "नहीं", "nahi", "ಬೇಡ", "beda")
            ):
                matched = [m for m in matched if m[2] != "confirm_no"]
                matched_names.discard("confirm_no")

        # Keep "yes pay" / "yes send" strictly as confirm_yes when confirming
        if "confirm_yes" in matched_names and "send_money" in matched_names:
            if any(
                self._phrase_matches(normalized, p)
                for p in ("yes", "yes send", "yes pay", "confirm", "ok send", "okay send")
            ):
                matched = [m for m in matched if m[2] != "send_money"]
                matched_names.discard("send_money")

        action_intents = {
            "check_balance",
            "send_money",
            "history",
            "pay_electricity_bill",
            "scan_qr",
            "count_cash",
            "lock",
            "help_me",
        }
        matched_actions = matched_names & action_intents
        if len(matched_actions) > 1:
            return {
                "raw_text": raw_text,
                "intent": "ambiguous",
                "amount": None,
                "contact": None,
                "extracted_amount": extracted_amount,
                "extracted_contact": extracted_contact,
                "confidence": 0.3,
                "needs_clarification": True,
                "clarification_prompt": (
                    "I heard more than one banking request. For safety, please say one command "
                    "at a time, such as 'check balance' or 'pay money to Steve'."
                ),
            }

        matched.sort(key=lambda item: (item[0], item[1]), reverse=True)
        chosen_intent = matched[0][2]

        amount = None
        contact = None
        needs_clarification = False
        clarification_prompt = None
        confidence = 0.94

        if chosen_intent == "send_money":
            amount = extracted_amount
            contact = extracted_contact
            if amount is None and contact is None:
                needs_clarification = True
                confidence = 0.72
                clarification_prompt = (
                    "Who would you like to pay? Say a contact name like Steve, Ravi, or Meera."
                )
            elif amount is None:
                needs_clarification = True
                confidence = 0.85
                clarification_prompt = (
                    f"How much amount would you like to pay to {contact}?"
                )
            elif contact is None:
                needs_clarification = True
                confidence = 0.75
                amt_label = int(amount) if float(amount).is_integer() else amount
                clarification_prompt = (
                    f"Who would you like to pay {amt_label} rupees to? Say a name like Steve or Ravi."
                )

        return {
            "raw_text": raw_text,
            "intent": chosen_intent,
            "amount": amount,
            "contact": contact,
            "extracted_amount": extracted_amount,
            "extracted_contact": extracted_contact,
            "confidence": confidence,
            "needs_clarification": needs_clarification,
            "clarification_prompt": clarification_prompt,
        }
