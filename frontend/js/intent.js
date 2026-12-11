/**
 * SightPay Client-Side Intent & Amount Parser (v3 — Instant 0ms Local Parsing)
 *
 * Full parity with backend/services/intent_service.py:
 * - Always returns extracted_amount and extracted_contact (so conversational "500" works instantly!)
 * - Handles Indian speech formats: "500", "₹500", "Rs. 500", "500.", "500/-", "500rs",
 *   "five hundred", "paanch sau", "aidu nooru", Devanagari "५००", Kannada "೫೦೦".
 * - Uses shared lang_config.json loaded from /config/languages.
 */

window.SightPayIntent = (function () {
  let langConfig = null;

  function setConfig(cfg) {
    langConfig = cfg;
  }

  function hasConfig() {
    return Boolean(langConfig);
  }

  function normalizeUnicodeDigits(str) {
    return String(str || "").replace(/[\u0966-\u096F\u0CE6-\u0CEF]/g, (ch) => {
      const code = ch.charCodeAt(0);
      if (code >= 0x0966 && code <= 0x096f) return String(code - 0x0966);
      if (code >= 0x0ce6 && code <= 0x0cef) return String(code - 0x0ce6);
      return ch;
    });
  }

  function normalizeText(text) {
    return normalizeUnicodeDigits(String(text || "").trim().toLowerCase())
      .replace(/₹/g, " ")
      .replace(/\/-/g, " ")
      .replace(/,/g, "")
      .replace(/\brs\.?\s*/g, " ")
      .replace(/[?!;:"'()[\]{}]/g, " ")
      .replace(/(^|\s)\.(?=\s|$)/g, " ")
      .replace(/\.(?!\d)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function phraseMatches(text, phrase) {
    const escaped = escapeRegex(phrase.toLowerCase());
    const re = new RegExp(`(?:^|\\s)${escaped}(?:$|\\s)`, "u");
    return re.test(text);
  }

  function extractAmountFromRaw(rawText) {
    const normalized = normalizeText(rawText);
    return extractAmount(normalized);
  }

  function extractAmount(normalized) {
    const consumed = new Set();
    if (!normalized) return { amount: null, consumed };

    // 1. Direct digits ("500", "1250.50", "-100")
    const digitMatch = normalized.match(/(?:^|\s)(-?\d+(?:\.\d+)?)(?:$|\s)/);
    if (digitMatch) {
      consumed.add(digitMatch[1]);
      const val = parseFloat(digitMatch[1]);
      if (!Number.isNaN(val)) {
        return { amount: val, consumed };
      }
    }

    // 2. Attached digits ("500rs", "500rupees", "rs500")
    const attachedMatch = normalized.match(/(-?\d+(?:\.\d+)?)/);
    if (attachedMatch) {
      consumed.add(attachedMatch[1]);
      const val = parseFloat(attachedMatch[1]);
      if (!Number.isNaN(val)) {
        return { amount: val, consumed };
      }
    }

    // 3. Spoken number words (English, Hindi, Kannada)
    const fallbackNumbers = {
      zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
      ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40,
      fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
      paanch: 5, panch: 5, das: 10, pachas: 50, aidu: 5, hattu: 10, aivattu: 50,
    };
    const fallbackScales = {
      hundred: 100, sau: 100, nooru: 100, nuru: 100,
      thousand: 1000, hazaar: 1000, hazar: 1000, savira: 1000,
      lakh: 100000, laksha: 100000,
    };

    const numberWords = (langConfig && langConfig.number_words) || fallbackNumbers;
    const scaleWords = (langConfig && langConfig.scale_words) || fallbackScales;
    const tokens = normalized.split(" ");

    let bestValue = null;
    let total = 0;
    let chunk = 0;
    let inNumber = false;
    const used = [];

    for (const tok of tokens) {
      if (Object.prototype.hasOwnProperty.call(numberWords, tok)) {
        inNumber = true;
        chunk += numberWords[tok];
        used.push(tok);
      } else if (Object.prototype.hasOwnProperty.call(scaleWords, tok)) {
        inNumber = true;
        const scale = scaleWords[tok];
        if (chunk === 0) chunk = 1;
        if (scale >= 1000) {
          total += chunk * scale;
          chunk = 0;
        } else {
          chunk *= scale;
        }
        used.push(tok);
      } else if (inNumber && tok === "and") {
        used.push(tok);
      } else if (inNumber) {
        bestValue = total + chunk;
        break;
      }
    }

    if (inNumber && bestValue === null) {
      bestValue = total + chunk;
    }

    if (bestValue !== null) {
      used.forEach((t) => consumed.add(t));
      return { amount: bestValue, consumed };
    }
    return { amount: null, consumed };
  }

  function extractContact(normalized, consumed, contacts = []) {
    for (const c of contacts) {
      const candidates = [c.contact_name, c.full_name].filter(Boolean);
      for (const cand of candidates) {
        if (phraseMatches(normalized, cand)) {
          return c.contact_name;
        }
      }
    }

    const stopWords = new Set((langConfig && langConfig.stop_words) || []);
    const numberWords = (langConfig && langConfig.number_words) || {};
    const scaleWords = (langConfig && langConfig.scale_words) || {};
    const tokens = normalized.split(" ");

    for (let i = 0; i < tokens.length; i += 1) {
      if ((tokens[i] === "to" || tokens[i] === "for") && i + 1 < tokens.length) {
        const parts = [];
        for (let j = i + 1; j < tokens.length; j += 1) {
          const nxt = tokens[j];
          if (
            stopWords.has(nxt) ||
            consumed.has(nxt) ||
            Object.prototype.hasOwnProperty.call(numberWords, nxt) ||
            Object.prototype.hasOwnProperty.call(scaleWords, nxt) ||
            /^-?\d+(?:\.\d+)?$/.test(nxt)
          ) {
            break;
          }
          parts.push(nxt);
        }
        if (parts.length > 0) {
          return parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
        }
      }
    }

    for (let i = 1; i < tokens.length; i += 1) {
      if (["ko", "को", "ge", "ಗೆ"].includes(tokens[i])) {
        const prev = tokens[i - 1];
        if (!stopWords.has(prev) && !consumed.has(prev) && !/^-?\d+(?:\.\d+)?$/.test(prev)) {
          return prev.charAt(0).toUpperCase() + prev.slice(1);
        }
      }
    }

    return null;
  }

  function parseLocal(rawText, contacts = []) {
    const normalized = normalizeText(rawText);
    const extractedAmtObj = extractAmount(normalized);
    const extractedAmount = extractedAmtObj.amount;
    const extractedContact = normalized
      ? extractContact(normalized, extractedAmtObj.consumed, contacts)
      : null;

    if (!normalized || !langConfig) {
      return {
        raw_text: rawText || "",
        intent: "unknown",
        amount: null,
        contact: null,
        extracted_amount: extractedAmount,
        extracted_contact: extractedContact,
        needs_clarification: true,
        clarification_prompt:
          "Sorry, I did not hear a clear command. Please repeat or say 'help'.",
      };
    }

    const intents = langConfig.intents || {};
    const matched = [];
    for (const [name, spec] of Object.entries(intents)) {
      let longest = 0;
      for (const phrase of spec.phrases || []) {
        if (phraseMatches(normalized, phrase)) {
          longest = Math.max(longest, phrase.length);
        }
      }
      if (longest > 0) {
        matched.push({ priority: spec.priority || 0, longest, name });
      }
    }

    if (matched.length === 0) {
      return {
        raw_text: rawText,
        intent: "unknown",
        amount: null,
        contact: null,
        extracted_amount: extractedAmount,
        extracted_contact: extractedContact,
        needs_clarification: true,
        clarification_prompt:
          "Sorry, I was not sure what you meant. Please repeat clearly, or say 'help'.",
      };
    }

    const names = new Set(matched.map((m) => m.name));
    let filtered = matched.slice();

    const suppress = (winner, loser) => {
      if (names.has(winner) && names.has(loser)) {
        filtered = filtered.filter((m) => m.name !== loser);
        names.delete(loser);
      }
    };

    suppress("help_me", "help");
    suppress("count_cash", "scan_qr");
    suppress("pay_electricity_bill", "send_money");
    suppress("nav_pay", "send_money");
    suppress("start_qr_practice", "scan_qr");
    suppress("scan_qr", "send_money");
    suppress("set_language_en", "change_language");
    suppress("set_language_hi", "change_language");
    suppress("set_language_kn", "change_language");

    if (names.has("confirm_yes") && names.has("send_money")) {
      if (["yes", "yes send", "yes pay", "confirm", "ok send", "okay send"].some((p) => phraseMatches(normalized, p))) {
        suppress("confirm_yes", "send_money");
      }
    }

    const actionIntents = [
      "check_balance",
      "send_money",
      "history",
      "pay_electricity_bill",
      "scan_qr",
      "count_cash",
      "lock",
      "help_me",
    ];
    const matchedActions = actionIntents.filter((a) => names.has(a));
    if (matchedActions.length > 1) {
      return {
        raw_text: rawText,
        intent: "ambiguous",
        amount: null,
        contact: null,
        extracted_amount: extractedAmount,
        extracted_contact: extractedContact,
        needs_clarification: true,
        clarification_prompt:
          "I heard more than one banking request. Please say one clear command at a time.",
      };
    }

    filtered.sort((a, b) => b.priority - a.priority || b.longest - a.longest);
    const chosen = filtered[0].name;

    let amount = null;
    let contact = null;
    let needsClarification = false;
    let clarificationPrompt = null;

    if (chosen === "send_money") {
      amount = extractedAmount;
      contact = extractedContact;
      if (amount === null && contact === null) {
        needsClarification = true;
        clarificationPrompt = "Who would you like to pay? Say Steve, Ravi, or Meera.";
      } else if (amount === null) {
        needsClarification = true;
        clarificationPrompt = `How much amount would you like to pay to ${contact}?`;
      } else if (contact === null) {
        needsClarification = true;
        clarificationPrompt = `Who would you like to pay ${amount} rupees to?`;
      }
    }

    return {
      raw_text: rawText,
      intent: chosen,
      amount,
      contact,
      extracted_amount: extractedAmount,
      extracted_contact: extractedContact,
      needs_clarification: needsClarification,
      clarification_prompt: clarificationPrompt,
    };
  }

  return {
    setConfig,
    hasConfig,
    extractAmountFromRaw,
    parseLocal,
  };
})();
