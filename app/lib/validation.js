// Invoice rules shared by the review app and the Tray pipeline steps.
"use strict";
function npiCheckDigit(nine) {
    const p = "80840" + String(nine).slice(0, 9);
    let total = 0, dbl = true;
    for (let i = p.length - 1; i >= 0; i--) {
        let n = parseInt(p.charAt(i), 10);
        if (dbl) {
            n *= 2;
            if (n > 9) {
                n -= 9;
            }
        }
        total += n;
        dbl = !dbl;
    }
    return String((10 - total % 10) % 10);
}
function npiValid(npi) {
    const s = String(npi || "");
    if (!/^\d{10}$/.test(s)) {
        return false;
    }
    return npiCheckDigit(s.slice(0, 9)) === s.charAt(9);
}
const UNMARKED = 0.85;
function tokenise(transcript) {
    const out = [];
    String(transcript || "").split(/\s+/).forEach((tok) => {
        if (!tok) {
            return;
        }
        const m = tok.match(/^(.*?)<\?(\d{1,3})>$/);
        const word = m ? m[1] : tok;
        const conf = m ? parseInt(m[2], 10) / 100 : UNMARKED;
        const norm = normaliseWord(word);
        if (norm) {
            out.push({ w: norm, c: conf });
        }
    });
    return out;
}
function normaliseWord(w) {
    return String(w).toLowerCase().replace(/[^a-z0-9]/g, "");
}
function ocrConfidence(tokens, value) {
    const want = String(value == null ? "" : value).split(/\s+/).map(normaliseWord).filter(Boolean);
    if (!want.length) {
        return null;
    }
    const positions = {};
    tokens.forEach((tk, i) => {
        if (!positions[tk.w]) {
            positions[tk.w] = [];
        }
        positions[tk.w].push(i);
    });
    let best = null;
    (positions[want[0]] || []).forEach((at) => {
        let ok = true, lo = 1;
        for (let k = 0; k < want.length; k++) {
            const tk = tokens[at + k];
            if (!tk || tk.w !== want[k]) {
                ok = false;
                break;
            }
            if (tk.c < lo) {
                lo = tk.c;
            }
        }
        if (ok && (best === null || lo > best)) {
            best = lo;
        }
    });
    if (best !== null) {
        return best;
    }
    let lowest = 1, found = 0;
    want.forEach((w) => {
        const occ = positions[w];
        if (!occ || !occ.length) {
            return;
        }
        let hi = 0;
        occ.forEach((i) => {
            if (tokens[i].c > hi) {
                hi = tokens[i].c;
            }
        });
        found++;
        if (hi < lowest) {
            lowest = hi;
        }
    });
    return found && found >= Math.ceil(want.length / 2) ? lowest : null;
}
const DEFAULT_FLOOR = 0.85;
function readFloor(envRows) {
    let floor = DEFAULT_FLOOR, source = "default";
    (envRows || []).forEach((row) => {
        const p = row && row.properties || {};
        const key = p["Column 1"];
        if (key !== "review_confidence_floor") {
            return;
        }
        const parsed = parseFloat(p["Column 2"]);
        if (!isNaN(parsed) && parsed > 0 && parsed <= 1) {
            floor = parsed;
            source = "environment table";
        }
    });
    return { floor, source };
}
function npiBearing(docType) {
    return docType !== "invoice";
}
function detectMultipleDocuments(transcript, docType) {
    const plain = String(transcript || "").replace(/<\?\d{1,3}>/g, "");
    const npis = [];
    if (npiBearing(docType)) {
        (plain.match(/\d{10}/g) || []).forEach((n) => {
            if (npiValid(n) && npis.indexOf(n) === -1) {
                npis.push(n);
            }
        });
    }
    const codes = [];
    (plain.toUpperCase().match(/A-(?:VYN|ZUR)-US-\d{4,6}-\d/g) || []).forEach((c) => {
        if (codes.indexOf(c) === -1) {
            codes.push(c);
        }
    });
    const reasons = [];
    if (npis.length > 1) {
        reasons.push(`${npis.length} different prescriber NPIs (${npis.join(", ")})`);
    }
    if (codes.length > 1) {
        reasons.push(`${codes.length} different form version codes (${codes.join(", ")})`);
    }
    return { multiple: reasons.length > 0, reasons, npis, codes };
}
const MONEY_TOLERANCE = 0.02;
function classifyVariance(variance, readConfidence, floor) {
    if (readConfidence === null || readConfidence === void 0 || readConfidence < floor) {
        return { finding: "SUSPECTED_MISREAD", direction: null };
    }
    return {
        finding: "PAYER_DISCREPANCY",
        direction: variance < 0 ? "underpaid" : "overpaid"
    };
}
const SIGN_AGNOSTIC_TOTALS = { adjustment: true };
function totalsDiffer(field, summed, printed) {
    if (printed === null || printed === void 0) {
        return null;
    }
    const diff = SIGN_AGNOSTIC_TOTALS[field] ? Math.round((Math.abs(summed) - Math.abs(printed)) * 100) / 100 : Math.round((summed - printed) * 100) / 100;
    return Math.abs(diff) > MONEY_TOLERANCE ? {
        field,
        summed,
        printed,
        difference: diff,
        comparedOn: SIGN_AGNOSTIC_TOTALS[field] ? "magnitude" : "signed value"
    } : null;
}
function pageGroups(pageTexts, docType) {
    var pages = pageTexts || [];
    if (pages.length <= 1) {
        return pages.length ? [[1]] : [];
    }
    var PAYMENT_LABEL = /(?:check|cheque)\s*(?:\/|or)?\s*(?:eft)?\s*(?:number|no\.?|#)?\s*[:#]?\s*((?:eft|chk|ach)?\s*[a-z0-9][a-z0-9-]{3,})/i;
    function identityOf(text) {
        var plain = String(text || "").replace(/<\?\d{1,3}>/g, "");
        var npis = {}, codes = {}, payments = {};
        if (npiBearing(docType)) {
            (plain.match(/\d{10}/g) || []).forEach(function(n) {
                if (npiValid(n)) {
                    npis[n] = true;
                }
            });
        }
        (plain.toUpperCase().match(/A-(?:VYN|ZUR)-US-\d{4,6}-\d/g) || []).forEach(function(c) {
            codes[c] = true;
        });
        var pay = PAYMENT_LABEL.exec(plain);
        if (pay) {
            payments[pay[1].toUpperCase().replace(/\s+/g, " ").trim()] = true;
        }
        return {
            npis: Object.keys(npis),
            codes: Object.keys(codes),
            payments: Object.keys(payments)
        };
    }
    function conflicts(group, id) {
        if (!id.npis.length && !id.codes.length && !id.payments.length) {
            return false;
        }
        var clash = false;
        function disjoint(seen, found) {
            return seen.length && found.length && found.every(function(v) {
                return seen.indexOf(v) === -1;
            });
        }
        if (disjoint(group.npis, id.npis)) {
            clash = true;
        }
        if (disjoint(group.codes, id.codes)) {
            clash = true;
        }
        if (disjoint(group.payments, id.payments)) {
            clash = true;
        }
        return clash;
    }
    var groups = [], current = null, state = null;
    pages.forEach(function(text, i) {
        var pageNo = i + 1;
        var id = identityOf(text);
        if (!current || conflicts(state, id)) {
            current = [];
            state = { npis: [], codes: [], payments: [] };
            groups.push(current);
        }
        current.push(pageNo);
        ["npis", "codes", "payments"].forEach(function(kind) {
            id[kind].forEach(function(v) {
                if (state[kind].indexOf(v) === -1) {
                    state[kind].push(v);
                }
            });
        });
    });
    return groups;
}
function parseMoney(v) {
    if (typeof v === "number") {
        return isFinite(v) ? v : null;
    }
    var s = String(v === null || v === void 0 ? "" : v).trim();
    if (!s) {
        return null;
    }
    var neg = /^\(.*\)$/.test(s) || /^-/.test(s) || /-$/.test(s) || /\bCR$/i.test(s);
    var digits = s.replace(/[^0-9.]/g, "");
    if (!/^\d*\.?\d+$/.test(digits)) {
        return null;
    }
    var n = parseFloat(digits);
    return neg ? -n : n;
}
var CURRENCY_SYMBOLS = { "$": "USD", "\xA3": "GBP", "\u20AC": "EUR", "\xA5": "JPY", "C$": "CAD", "A$": "AUD" };
var DOLLAR_COUNTRIES = { CA: "CAD", AU: "AUD", NZ: "NZD", SG: "SGD", HK: "HKD" };
function currencyCode(v, vendorCountry) {
    var s = String(v || "").trim();
    if (!s) {
        return null;
    }
    var iso = /\b([A-Z]{3})\b/.exec(s.toUpperCase());
    if (iso) {
        return iso[1];
    }
    var keys = Object.keys(CURRENCY_SYMBOLS).sort(function(a, b) {
        return b.length - a.length;
    });
    for (var i = 0; i < keys.length; i++) {
        if (s.indexOf(keys[i]) !== -1) {
            var code = CURRENCY_SYMBOLS[keys[i]];
            var local = DOLLAR_COUNTRIES[String(vendorCountry || "").trim().toUpperCase()];
            return keys[i] === "$" && local ? local : code;
        }
    }
    return null;
}
function round2(n) {
    return Math.round(n * 100) / 100;
}
function invoiceLineBalances(line) {
    var q = parseMoney(line && line.quantity);
    var p = parseMoney(line && line.unit_price);
    var a = parseMoney(line && line.amount);
    if (q === null || p === null || a === null) {
        return null;
    }
    var expected = round2(q * p);
    var variance = round2(a - expected);
    var tolerance = Math.max(MONEY_TOLERANCE, Math.abs(q) * 5e-3);
    return { expected, variance, balances: Math.abs(variance) <= tolerance };
}
function invoiceTotalsFindings(inv) {
    var out = [];
    var lines = inv && inv.line_items || [];
    var amounts = lines.map(function(l) {
        return parseMoney(l && l.amount);
    }).filter(function(n) {
        return n !== null;
    });
    var summed = amounts.length ? round2(amounts.reduce(function(a, b) {
        return a + b;
    }, 0)) : null;
    var unpriced = amounts.length < lines.length;
    var subtotal = parseMoney(inv && inv.subtotal);
    var discount = parseMoney(inv && inv.discount);
    var tax = parseMoney(inv && inv.tax_amount);
    var shipping = parseMoney(inv && inv.shipping);
    var total = parseMoney(inv && inv.total);
    var paid = parseMoney(inv && inv.amount_paid);
    var balance = parseMoney(inv && inv.balance_due);
    if (summed !== null && subtotal !== null) {
        var gross = round2(amounts.filter(function(n) {
            return n > 0;
        }).reduce(function(a, b) {
            return a + b;
        }, 0));
        var d1 = totalsDiffer("subtotal", summed, subtotal);
        if (d1 && !totalsDiffer("subtotal", gross, subtotal)) {
            d1 = null;
        }
        if (d1 && total !== null && tax && !totalsDiffer("total", summed, total)) {
            d1.soft = true;
            d1.why = "tax_inclusive_lines";
        } else if (d1 && unpriced) {
            d1.soft = true;
            d1.why = "unpriced_lines";
        }
        if (d1) {
            out.push(d1);
        }
    }
    var base = subtotal !== null ? subtotal : summed;
    if (base !== null && total !== null) {
        var expectTotal = round2(base - Math.abs(discount || 0) + (tax || 0) + (shipping || 0));
        if (subtotal === null && discount !== null && amounts.some(function(n) {
            return n < 0;
        })) {
            expectTotal = round2(base + (tax || 0) + (shipping || 0));
        }
        var d2 = totalsDiffer("total", expectTotal, total);
        var negatives = round2(amounts.filter(function(n) {
            return n < 0;
        }).reduce(function(a, b) {
            return a + b;
        }, 0));
        if (d2 && subtotal !== null && discount === null && negatives < 0 && !totalsDiffer("total", round2(subtotal + negatives + (tax || 0) + (shipping || 0)), total)) {
            d2 = null;
        }
        if (d2 && subtotal === null && tax && !totalsDiffer("total", summed, total)) {
            d2 = null;
        }
        if (d2 && subtotal === null) {
            d2.soft = true;
            d2.why = unpriced ? "unpriced_lines" : "lines_only";
        }
        if (d2) {
            out.push(d2);
        }
    }
    if (total !== null && balance !== null) {
        var d3 = totalsDiffer("balance_due", round2(total - (paid || 0)), balance);
        if (d3) {
            out.push(d3);
        }
    }
    return out;
}
function taxRateFinding(subtotal, taxAmount, ratePercent, shipping, discount) {
    var s = parseMoney(subtotal), t = parseMoney(taxAmount), r = parseMoney(ratePercent);
    if (s === null || t === null || r === null) {
        return null;
    }
    var sh = parseMoney(shipping) || 0, di = Math.abs(parseMoney(discount) || 0);
    var bases = [s, round2(s - di + sh), round2(s + sh), round2(s - di)];
    var fits = bases.some(function(b) {
        return Math.abs(round2(t - round2(b * r / 100))) <= MONEY_TOLERANCE;
    });
    if (fits) {
        return null;
    }
    var expected = round2(s * r / 100);
    return { field: "tax_amount", expected, printed: t, rate: r, difference: round2(t - expected) };
}
var MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function isoDate(y, m, d) {
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
        return null;
    }
    return dt.toISOString().slice(0, 10);
}
function parseInvoiceDate(raw, dayFirst) {
    var s = String(raw || "").trim();
    if (!s) {
        return null;
    }
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) {
        var iso0 = isoDate(+m[1], +m[2], +m[3]);
        return iso0 ? { iso: iso0, ambiguous: false } : null;
    }
    m = /^(\d{1,2})\s*[\/.\-]\s*(\d{1,2})\s*[\/.\-]\s*(\d{2,4})$/.exec(s);
    if (m) {
        var a = +m[1], b = +m[2], y = +m[3];
        if (y < 100) {
            y += 2e3;
        }
        var ambiguous = a <= 12 && b <= 12 && a !== b;
        var day = a > 12 ? a : b > 12 ? b : dayFirst ? a : b;
        var month = a > 12 ? b : b > 12 ? a : dayFirst ? b : a;
        var iso1 = isoDate(y, month, day);
        return iso1 ? { iso: iso1, ambiguous } : null;
    }
    var words = s.toLowerCase().replace(/,/g, " ").replace(/[\-.\/]/g, " ").replace(/(\d)(st|nd|rd|th)\b/g, "$1").split(/\s+/).filter(function(w) {
        return w && !/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/.test(w);
    });
    var mi = -1, nums = [];
    words.forEach(function(w) {
        var k = MONTHS.indexOf(w.slice(0, 3));
        if (k !== -1 && /^[a-z]+$/.test(w)) {
            mi = k;
        } else if (/^\d+$/.test(w)) {
            nums.push(+w);
        }
    });
    if (mi !== -1 && nums.length === 1 && nums[0] > 31) {
        var iso3 = isoDate(nums[0], mi + 1, 1);
        return iso3 ? { iso: iso3, ambiguous: false, monthOnly: true } : null;
    }
    if (mi === -1 || nums.length !== 2) {
        return null;
    }
    var yr = nums[0] > 31 ? nums[0] : nums[1];
    var dd = nums[0] > 31 ? nums[1] : nums[0];
    if (yr < 100) {
        yr += 2e3;
    }
    var iso2 = isoDate(yr, mi + 1, dd);
    return iso2 ? { iso: iso2, ambiguous: false } : null;
}
function termsDays(terms) {
    var s = String(terms || "").toLowerCase();
    if (!s.trim()) {
        return null;
    }
    if (/(upon|on) receipt|immediate/.test(s)) {
        return 0;
    }
    var m = /net\s*(\d{1,3})/.exec(s) || /(\d{1,3})\s*days?/.exec(s);
    return m ? +m[1] : null;
}
function dueDateFinding(invoiceIso, dueIso, terms) {
    if (!invoiceIso || !dueIso) {
        return null;
    }
    var inv = Date.parse(invoiceIso), due = Date.parse(dueIso);
    if (isNaN(inv) || isNaN(due)) {
        return null;
    }
    var actual = Math.round((due - inv) / 864e5);
    if (actual < 0) {
        return { severity: "error", code: "DUE_BEFORE_INVOICE", days: actual };
    }
    var allowed = termsDays(terms);
    var implausible = actual > 365 || allowed !== null && allowed > 0 && actual > 2 * allowed || allowed === 0 && actual > 30;
    if (implausible) {
        return { severity: "error", code: "DUE_DATE_IMPLAUSIBLE", days: actual, termsDays: allowed };
    }
    if (allowed === null || actual === allowed) {
        return null;
    }
    return { severity: "warning", code: "DUE_DATE_TERMS_MISMATCH", days: actual, termsDays: allowed };
}
function ukVatValid(v) {
    var s = String(v || "").toUpperCase().replace(/^GB/, "").replace(/[\s.\-]/g, "");
    if (!/^\d{9}(\d{3})?$/.test(s)) {
        return false;
    }
    var sum = 0;
    for (var i = 0; i < 7; i++) {
        sum += (8 - i) * parseInt(s.charAt(i), 10);
    }
    sum += parseInt(s.slice(7, 9), 10);
    return sum % 97 === 0 || (sum + 55) % 97 === 0;
}
function ibanValid(v) {
    var s = String(v || "").toUpperCase().replace(/\s/g, "");
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) {
        return false;
    }
    var r = s.slice(4) + s.slice(0, 4);
    var rem = 0;
    for (var i = 0; i < r.length; i++) {
        var c = r.charAt(i);
        var n = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
        for (var j = 0; j < n.length; j++) {
            rem = (rem * 10 + parseInt(n.charAt(j), 10)) % 97;
        }
    }
    return rem === 1;
}
function sortCodeValid(v) {
    return /^\d{6}$/.test(String(v || "").replace(/[\s\-]/g, ""));
}
function abaRoutingValid(v) {
    var s = String(v || "").replace(/\D/g, "");
    if (s.length !== 9) {
        return false;
    }
    var w = [3, 7, 1], sum = 0;
    for (var i = 0; i < 9; i++) {
        sum += w[i % 3] * parseInt(s.charAt(i), 10);
    }
    return sum % 10 === 0;
}
function companyKey(name) {
    var trading = /\b(?:dba|d\/b\/a|t\/a|trading as)\b\.?\s*(.+)$/i.exec(String(name || ""));
    return String(trading ? trading[1] : name || "").toLowerCase().replace(/&/g, " and ").replace(/\b(inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty)\b\.?/g, " ").replace(/[^a-z0-9]/g, "");
}
function vendorIsCustomer(vendor, billTo, ownNames) {
    var v = companyKey(vendor);
    if (!v) {
        return null;
    }
    var firstLine = String(billTo || "").split(/\n|,/)[0];
    var b = companyKey(firstLine);
    if (b && b.length >= 3 && (v === b || v.indexOf(b) === 0 || b.indexOf(v) === 0)) {
        return "bill_to";
    }
    var own = (ownNames || []).map(companyKey).filter(function(n) {
        return n.length >= 3;
    });
    for (var i = 0; i < own.length; i++) {
        if (v === own[i] || v.indexOf(own[i]) === 0) {
            return "own_company";
        }
    }
    return null;
}
var COMPANY_SUFFIX = /\b(inc|incorporated|ltd|limited|llc|llp|plc|corp|corporation|gmbh|ag|bv|pty|sa)\b\.?/i;
function billedToOtherCompany(billTo, ownNames) {
    var text = String(billTo || "");
    var own = (ownNames || []).map(companyKey).filter(function(n) {
        return n.length >= 3;
    });
    if (!own.length || !COMPANY_SUFFIX.test(text)) {
        return null;
    }
    var whole = companyKey(text.replace(/\n/g, " "));
    for (var i = 0; i < own.length; i++) {
        if (whole.indexOf(own[i]) !== -1) {
            return null;
        }
    }
    var line = text.split(/\n/).filter(function(l) {
        return COMPANY_SUFFIX.test(l);
    })[0] || text;
    return line.trim();
}
function invoiceKey(vendor, invoiceNumber) {
    var v = companyKey(vendor);
    var n = String(invoiceNumber || "").toUpperCase().trim(), prev;
    do {
        prev = n;
        n = n.replace(/^(INVOICE|INV|NO|NUMBER|#)[\s.:#\-]*/, "");
    } while (n !== prev && n);
    n = n.replace(/[^A-Z0-9]/g, "").replace(/^0+(?=.)/, "");
    return v && n ? v + "|" + n : null;
}
var INVOICE_REQUIRED = ["vendor_name", "invoice_number", "invoice_date", "total", "currency"];
var NOT_PAYABLE_KINDS = {
    receipt: true,
    payment_confirmation: true,
    credit_note: true,
    statement: true,
    purchase_order: true,
    quote: true,
    not_a_bill: true
};
var NOT_A_BILL_KINDS = { purchase_order: "a purchase order", quote: "a quote", not_a_bill: "not a bill" };
var INVOICE_CHECK_IDS = [
    "is_bill",
    "required",
    "page_text",
    "on_page",
    "confidence",
    "currency",
    "totals",
    "lines",
    "tax_rate",
    "dates",
    "due_date",
    "vendor",
    "bill_to",
    "vat",
    "iban",
    "sort_code",
    "routing",
    "limit",
    "duplicate",
    "paid",
    "bank",
    "custom"
];
function totalsCheckable(inv) {
    var lines = inv && inv.line_items || [];
    var summed = lines.some(function(l) {
        return parseMoney(l && l.amount) !== null;
    });
    var subtotal = parseMoney(inv && inv.subtotal), total = parseMoney(inv && inv.total), balance = parseMoney(inv && inv.balance_due);
    return summed && subtotal !== null || (subtotal !== null || summed) && total !== null || total !== null && balance !== null;
}
function invoiceChecksRun(inv, confidence, errors, warnings, low, ran) {
    var has = function(x) {
        return x !== null && x !== void 0 && String(x).trim() !== "";
    };
    var failed = function(codes) {
        return errors.some(function(e) {
            return codes.indexOf(e.code) !== -1;
        });
    };
    var noted = function(test) {
        return warnings.some(function(w) {
            return test(String(w.field || ""));
        });
    };
    var out = {};
    var put = function(id, codes, warnTest) {
        out[id] = failed(codes) ? "f" : warnTest && noted(warnTest) ? "w" : "p";
    };
    put("is_bill", ["NOT_A_BILL"]);
    put("required", ["MISSING_REQUIRED"]);
    var STOPPERS = [
        "vendor_name",
        "invoice_number",
        "invoice_date",
        "total",
        "currency",
        "due_date",
        "bank_account_number",
        "bank_iban",
        "bank_sort_code",
        "bank_routing_number",
        "bank_swift"
    ];
    if (STOPPERS.some(function(k) {
        return k in confidence && has(inv[k]);
    })) {
        put("on_page", ["NOT_ON_PAGE"], function(f) {
            return f === "currency";
        });
    }
    if (Object.keys(confidence).some(function(k) {
        return typeof confidence[k] === "number";
    })) {
        out.confidence = low.some(function(l) {
            return l.required;
        }) ? "f" : low.length ? "w" : "p";
    }
    if (has(inv.currency)) {
        put("currency", ["UNKNOWN_CURRENCY"]);
    }
    if (totalsCheckable(inv)) {
        put("totals", ["DOES_NOT_ADD_UP", "SUSPECTED_MISREAD"], function(f) {
            return f === "subtotal" || f === "total" || f === "balance_due";
        });
    }
    if ((inv.line_items || []).some(function(l) {
        return invoiceLineBalances(l || {});
    })) {
        out.lines = noted(function(f) {
            return f.indexOf("line_items[") === 0;
        }) ? "w" : "p";
    }
    if (parseMoney(inv.subtotal) !== null && parseMoney(inv.tax_amount) !== null && parseMoney(inv.tax_rate) !== null) {
        put("tax_rate", ["TAX_RATE_MISMATCH"]);
    }
    if (has(inv.invoice_date)) {
        put("dates", ["BAD_DATE"], function(f) {
            return f === "invoice_date";
        });
    }
    if (ran.dueChecked) {
        put("due_date", ["DUE_BEFORE_INVOICE", "DUE_DATE_IMPLAUSIBLE", "DUE_DATE_TERMS_MISMATCH"], function(f) {
            return f === "due_date";
        });
    }
    if (has(inv.vendor_name)) {
        put("vendor", ["VENDOR_IS_CUSTOMER"]);
    }
    if (has(inv.bill_to) && !ran.vendorIsCustomer) {
        put("bill_to", ["BILLED_TO_OTHER_COMPANY"]);
    }
    if (ran.ukVat && has(inv.vendor_vat_number) && /^(GB)?[\s\d]+$/i.test(String(inv.vendor_vat_number).trim())) {
        put("vat", ["VAT_CHECKSUM"]);
    }
    if (has(inv.bank_iban)) {
        put("iban", ["IBAN_CHECKSUM"]);
    }
    if (has(inv.bank_sort_code)) {
        put("sort_code", ["BAD_SORT_CODE"]);
    }
    if (has(inv.bank_routing_number)) {
        put("routing", ["ROUTING_CHECKSUM"]);
    }
    if (ran.limitChecked) {
        put("limit", ["OVER_APPROVAL_LIMIT", "NO_APPROVAL_LIMIT"]);
    }
    return out;
}
function validateInvoice(inv, confidence, floor, opts) {
    inv = inv || {};
    opts = opts || {};
    confidence = confidence || {};
    var errors = [], warnings = [], low = [];
    var f = typeof floor === "number" ? floor : DEFAULT_FLOOR;
    INVOICE_REQUIRED.forEach(function(k) {
        if (k === "invoice_number" && PAYMENT_KINDS[String(inv.document_kind || "").toLowerCase()]) {
            return;
        }
        var val = inv[k];
        if (val === null || val === void 0 || String(val).trim() === "") {
            errors.push({ field: k, code: "MISSING_REQUIRED", message: k.replace(/_/g, " ") + " was not found" });
        }
    });
    var blank = function(x) {
        return x === null || x === void 0 || String(x).trim() === "";
    };
    if (!blank(inv.bank_account_number) && blank(inv.bank_name)) {
        errors.push({ field: "bank_name", code: "MISSING_REQUIRED", message: "Bank name was not found; it is needed with the account number" });
    }
    var cur = currencyCode(inv.currency, inv.vendor_country);
    if (inv.currency && !cur) {
        errors.push({ field: "currency", code: "UNKNOWN_CURRENCY", message: "Currency not recognised", value: String(inv.currency) });
    }
    var SOFT_WHY = {
        tax_inclusive_lines: "the line amounts include tax and add up to the total instead",
        unpriced_lines: "some lines print no amount",
        lines_only: "there is no printed subtotal, so the lines may not itemise the whole charge"
    };
    invoiceTotalsFindings(inv).forEach(function(d) {
        var c = confidence[d.field];
        var totalClean = typeof confidence.total === "number" && confidence.total >= f;
        if (d.soft && totalClean) {
            warnings.push({ field: d.field, message: "Lines add up to " + d.summed + " against a printed " + d.field.replace(/_/g, " ") + " of " + d.printed + "; " + SOFT_WHY[d.why] });
            return;
        }
        var finding = classifyVariance(d.difference, typeof c === "number" ? c : null, f).finding;
        var clean = finding === "PAYER_DISCREPANCY";
        errors.push({
            field: d.field,
            code: clean ? "DOES_NOT_ADD_UP" : "SUSPECTED_MISREAD",
            message: (clean ? "Printed " : "Possibly misread: printed ") + d.field.replace(/_/g, " ") + " " + d.printed + ", but the extracted figures give " + d.summed + " \u2014 check the lines against the page",
            value: String(d.printed)
        });
    });
    (inv.line_items || []).forEach(function(line, i) {
        var r = invoiceLineBalances(line);
        if (r && !r.balances) {
            warnings.push({ field: "line_items[" + i + "]", message: "Quantity \xD7 unit price is " + r.expected + ", line shows " + parseMoney(line.amount) });
        }
    });
    var tf = taxRateFinding(inv.subtotal, inv.tax_amount, inv.tax_rate, inv.shipping, inv.discount);
    if (tf) {
        errors.push({
            field: "tax_amount",
            code: "TAX_RATE_MISMATCH",
            message: tf.rate + "% of the subtotal is " + tf.expected + ", printed " + tf.printed,
            value: String(tf.printed)
        });
    }
    var guessDayFirst = cur === "GBP" || cur === "EUR" || /^(GB|UK|IE|FR|DE|ES|IT|NL|AU|NZ)$/i.test(String(inv.vendor_country || ""));
    var dayFirst = guessDayFirst, resolvedByTerms = false;
    var period = termsDays(inv.payment_terms);
    var probeInv = parseInvoiceDate(inv.invoice_date, guessDayFirst);
    var probeDue = parseInvoiceDate(inv.due_date, guessDayFirst);
    if (period !== null && probeInv && probeDue && (probeInv.ambiguous || probeDue.ambiguous)) {
        var fits = [guessDayFirst, !guessDayFirst].filter(function(df) {
            var a = parseInvoiceDate(inv.invoice_date, df), b = parseInvoiceDate(inv.due_date, df);
            return a && b && Math.round((Date.parse(b.iso) - Date.parse(a.iso)) / 864e5) === period;
        });
        if (fits.length === 1) {
            dayFirst = fits[0];
            resolvedByTerms = true;
        }
    }
    var invD = parseInvoiceDate(inv.invoice_date, dayFirst);
    var dueD = parseInvoiceDate(inv.due_date, dayFirst);
    if (inv.invoice_date && !invD) {
        errors.push({ field: "invoice_date", code: "BAD_DATE", message: "Invoice date is not a date", value: String(inv.invoice_date) });
    }
    if (!resolvedByTerms) {
        [["invoice_date", invD], ["due_date", dueD]].forEach(function(p) {
            if (p[1] && p[1].ambiguous) {
                warnings.push({ field: p[0], message: "Day and month are both 12 or under; read as " + (dayFirst ? "day/month" : "month/day") + " (" + p[1].iso + ")" });
            }
        });
    }
    if (invD && invD.monthOnly) {
        warnings.push({ field: "invoice_date", message: "Only a month is printed; read as " + invD.iso });
    }
    var dd = invD && invD.monthOnly ? null : dueDateFinding(invD && invD.iso, dueD && dueD.iso, inv.payment_terms);
    if (dd && dd.code === "DUE_BEFORE_INVOICE") {
        errors.push({ field: "due_date", code: dd.code, message: "Due date is before the invoice date", value: String(inv.due_date) });
    } else if (dd && dd.severity === "error") {
        errors.push({
            field: "due_date",
            code: dd.code,
            value: String(inv.due_date),
            message: "Due " + dd.days + " days after the invoice" + (dd.termsDays !== null ? "; terms say " + dd.termsDays : "") + " \u2014 check the due date against the page"
        });
    } else if (dd) {
        warnings.push({ field: "due_date", message: "Due " + dd.days + " days after the invoice; terms say " + dd.termsDays });
    }
    var who = vendorIsCustomer(inv.vendor_name, inv.bill_to, opts.ownCompanyNames);
    if (who) {
        errors.push({
            field: "vendor_name",
            code: "VENDOR_IS_CUSTOMER",
            value: String(inv.vendor_name),
            message: "The vendor was read as " + inv.vendor_name + ", which is " + (who === "bill_to" ? "the Bill To" : "our own company") + " \u2014 check who issued this invoice"
        });
    }
    var other = who ? null : billedToOtherCompany(inv.bill_to, opts.ownCompanyNames);
    if (other) {
        errors.push({
            field: "bill_to",
            code: "BILLED_TO_OTHER_COMPANY",
            value: other,
            message: "Addressed to " + other + ", not to us \u2014 check it was meant for us before paying"
        });
    }
    var ukVat = /^GB/i.test(String(inv.vendor_vat_number || "").trim()) || /^(GB|UK)$/i.test(String(inv.vendor_country || ""));
    if (inv.vendor_vat_number && ukVat && /^(GB)?[\s\d]+$/i.test(String(inv.vendor_vat_number).trim()) && !ukVatValid(inv.vendor_vat_number)) {
        errors.push({ field: "vendor_vat_number", code: "VAT_CHECKSUM", message: "UK VAT number fails its check digits", value: String(inv.vendor_vat_number) });
    }
    if (inv.bank_iban && !ibanValid(inv.bank_iban)) {
        errors.push({ field: "bank_iban", code: "IBAN_CHECKSUM", message: "IBAN fails its check digits", value: String(inv.bank_iban) });
    }
    if (inv.bank_sort_code && !sortCodeValid(inv.bank_sort_code)) {
        errors.push({ field: "bank_sort_code", code: "BAD_SORT_CODE", message: "Sort code is not six digits", value: String(inv.bank_sort_code) });
    }
    if (inv.bank_routing_number && !abaRoutingValid(inv.bank_routing_number)) {
        errors.push({ field: "bank_routing_number", code: "ROUTING_CHECKSUM", message: "Routing number fails its check digit", value: String(inv.bank_routing_number) });
    }
    var stoppers = {
        vendor_name: 1,
        invoice_number: 1,
        invoice_date: 1,
        total: 1,
        currency: 1,
        due_date: 1,
        bank_account_number: 1,
        bank_iban: 1,
        bank_sort_code: 1,
        bank_routing_number: 1,
        bank_swift: 1
    };
    Object.keys(confidence).forEach(function(k) {
        var c = confidence[k];
        if (typeof c === "number" && c < f && inv[k] !== null && inv[k] !== void 0 && inv[k] !== "") {
            low.push({ field: k, confidence: c, required: !!stoppers[k] });
        }
    });
    var bothUSParties = isUnitedStates(inv.vendor_country) && isUnitedStates(inv.bill_to_country);
    Object.keys(stoppers).forEach(function(k) {
        if (!(k in confidence) || confidence[k] !== null) {
            return;
        }
        if (inv[k] === null || inv[k] === void 0 || String(inv[k]).trim() === "") {
            return;
        }
        if (k === "currency" && bothUSParties) {
            warnings.push({ field: k, message: "No currency is printed; read as USD because the vendor and bill-to are both in the US" });
            return;
        }
        errors.push({
            field: k,
            code: "NOT_ON_PAGE",
            value: String(inv[k]),
            message: k.replace(/_/g, " ") + " " + String(inv[k]) + " was not found on the page \u2014 check it against the document"
        });
    });
    var kind = String(inv.document_kind || "invoice").toLowerCase();
    var balance = parseMoney(inv.balance_due), total = parseMoney(inv.total), paid = parseMoney(inv.amount_paid);
    var settled = balance !== null && Math.abs(balance) <= MONEY_TOLERANCE && total !== null && Math.abs(total) > MONEY_TOLERANCE || paid !== null && total !== null && paid >= total - MONEY_TOLERANCE && total > 0;
    var payable = !NOT_PAYABLE_KINDS[kind] && !settled;
    if (!payable && kind === "invoice") {
        warnings.push({ field: "balance_due", message: "Marked as already paid; filed, not queued for payment" });
    }
    if (NOT_A_BILL_KINDS[kind]) {
        errors.unshift({
            field: "document_kind",
            code: "NOT_A_BILL",
            value: kind,
            message: "This looks like " + NOT_A_BILL_KINDS[kind] + ", not an invoice: there is nothing to pay. Reject it, or correct the kind if it is a bill"
        });
    }
    var limits = opts.autoApproveLimits || (typeof opts.autoApproveLimit === "number" ? { USD: opts.autoApproveLimit } : null);
    if (payable && limits && total !== null && cur) {
        var bothUS = isUnitedStates(inv.vendor_country) && isUnitedStates(inv.bill_to_country);
        var limit = typeof limits[cur] === "number" ? limits[cur] : bothUS && typeof limits.USD === "number" ? limits.USD : null;
        if (limit === null) {
            errors.push({
                field: "total",
                code: "NO_APPROVAL_LIMIT",
                value: String(total),
                message: "No auto-approval limit is set for " + cur + ", and the vendor and bill-to are not both in the US"
            });
        } else if (total > limit) {
            errors.push({
                field: "total",
                code: "OVER_APPROVAL_LIMIT",
                value: String(total),
                message: "Total " + total + " " + cur + " is over the auto-approval limit of " + limit + " " + (typeof limits[cur] === "number" ? cur : "USD")
            });
        }
    }
    var checks = invoiceChecksRun(inv, confidence, errors, warnings, low, {
        invDate: invD,
        dueDate: dueD,
        dueChecked: !!(invD && !invD.monthOnly && dueD),
        ukVat,
        limitChecked: !!(payable && limits && total !== null && cur),
        vendorIsCustomer: !!who
    });
    var blocking = errors.length > 0 || low.some(function(l) {
        return l.required;
    });
    var reason = errors.length ? errors[0].message : low.some(function(l) {
        return l.required;
    }) ? "Low read confidence on " + low.filter(function(l) {
        return l.required;
    }).map(function(l) {
        return l.field.replace(/_/g, " ");
    }).join(", ") : null;
    return {
        errors,
        warnings,
        low_confidence_fields: low,
        checks,
        review_reason: reason,
        payable,
        route: blocking ? "needs_review" : payable ? "auto_approved" : "filed",
        currency: cur,
        invoice_date_iso: invD ? invD.iso : null,
        due_date_iso: dueD ? dueD.iso : null,
        date_order: invD && (invD.ambiguous || dueD && dueD.ambiguous) ? (resolvedByTerms ? "resolved by terms" : "assumed") + " " + (dayFirst ? "day/month" : "month/day") : null,
        invoice_key: invoiceKey(inv.vendor_name, inv.invoice_number)
    };
}
function tokeniseRaw(transcript) {
    var out = [];
    String(transcript || "").split(/\s+/).forEach(function(tok) {
        if (!tok) {
            return;
        }
        var m = tok.match(/^(.*?)<\?(\d{1,3})>$/);
        out.push({ t: m ? m[1] : tok, c: m ? parseInt(m[2], 10) / 100 : UNMARKED });
    });
    return out;
}
var CURRENCY_PRINTED = {
    USD: ["$"],
    GBP: ["\xA3"],
    EUR: ["\u20AC"],
    JPY: ["\xA5", "\u5186"],
    CAD: ["$"],
    AUD: ["$"],
    NZD: ["$"],
    SGD: ["$"],
    HKD: ["$"]
};
function currencyConfidence(raw, value) {
    var s = String(value || "").trim();
    if (!s) {
        return null;
    }
    var iso = /\b([A-Z]{3})\b/.exec(s.toUpperCase());
    var cands = iso ? [iso[1]].concat(CURRENCY_PRINTED[iso[1]] || []) : [s];
    var best = null;
    raw.forEach(function(tk) {
        var hit = cands.some(function(c) {
            return /^[A-Z]{3}$/.test(c) ? new RegExp("(^|[^A-Z])" + c + "([^A-Z]|$)").test(tk.t.toUpperCase()) : tk.t.indexOf(c) !== -1;
        });
        if (hit && (best === null || tk.c > best)) {
            best = tk.c;
        }
    });
    return best;
}
function dateConfidence(raw, value) {
    var want = {}, monthOnly = false;
    [true, false].forEach(function(df) {
        var p = parseInvoiceDate(value, df);
        if (p) {
            want[p.iso] = true;
            monthOnly = monthOnly || !!p.monthOnly;
        }
    });
    if (!Object.keys(want).length) {
        return null;
    }
    var sep = function(t) {
        return /^[\-\/.,]+$/.test(t);
    };
    var datey = function(t) {
        return /\d/.test(t) || sep(t) || MONTHS.indexOf(t.toLowerCase().replace(/[^a-z]/g, "").slice(0, 3)) !== -1 || /^(mon|tue|wed|thu|fri|sat|sun)/i.test(t);
    };
    var best = null;
    for (var i = 0; i < raw.length; i++) {
        if (!datey(raw[i].t) || sep(raw[i].t)) {
            continue;
        }
        var lo = 1, words = [];
        for (var n = 0; n < 7 && i + n < raw.length && datey(raw[i + n].t); n++) {
            words.push(raw[i + n].t);
            if (raw[i + n].c < lo) {
                lo = raw[i + n].c;
            }
            var s = words.join(" ").replace(/^[(\[]+|[,;:.)\]\-\/\s]+$/g, "");
            var hit = [true, false].some(function(df) {
                var p = parseInvoiceDate(s, df);
                return p && want[p.iso] && (!p.monthOnly || monthOnly);
            });
            if (hit && (best === null || lo > best)) {
                best = lo;
            }
        }
    }
    return best;
}
var BANK_FIELDS = { bank_account_number: 1, bank_iban: 1, bank_sort_code: 1, bank_routing_number: 1, bank_swift: 1 };
function exactRunConfidence(tokens, value, raw) {
    var target = normaliseWord(String(value === null || value === void 0 ? "" : value).replace(/\s+/g, ""));
    if (!target) {
        return null;
    }
    if (raw) {
        var pieces = [];
        raw.forEach(function(tk) {
            String(tk.t).split(":").forEach(function(part) {
                var w = normaliseWord(part);
                if (w) {
                    pieces.push({ w, c: tk.c });
                }
            });
        });
        var viaRaw = exactRunConfidence(pieces, value);
        if (viaRaw !== null) {
            return viaRaw;
        }
    }
    var best = null;
    for (var i = 0; i < tokens.length; i++) {
        if (target.indexOf(tokens[i].w) !== 0) {
            continue;
        }
        var acc = "", lo = 1;
        for (var j = i; j < tokens.length; j++) {
            acc += tokens[j].w;
            if (tokens[j].c < lo) {
                lo = tokens[j].c;
            }
            if (acc === target) {
                if (best === null || lo > best) {
                    best = lo;
                }
                break;
            }
            if (target.indexOf(acc) !== 0) {
                break;
            }
        }
    }
    return best;
}
function invoiceFieldConfidence(tokens, value, field, raw) {
    if (field === "currency" && raw) {
        return currencyConfidence(raw, value);
    }
    if ((field === "invoice_date" || field === "due_date") && raw) {
        var dc = dateConfidence(raw, value);
        if (dc !== null) {
            return dc;
        }
    }
    if (BANK_FIELDS[field]) {
        return exactRunConfidence(tokens, value, raw);
    }
    if (typeof value === "number" && isFinite(value)) {
        var abs = Math.abs(value);
        var fixed = abs.toFixed(2);
        var grouped = fixed.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        var tries = [grouped, fixed, String(abs), grouped.replace(/\.00$/, "")];
        var best = null;
        tries.forEach(function(t) {
            var c = ocrConfidence(tokens, t);
            if (c !== null && (best === null || c > best)) {
                best = c;
            }
        });
        return best;
    }
    var oc = ocrConfidence(tokens, value);
    return oc !== null ? oc : exactRunConfidence(tokens, value, raw);
}
function invoiceBankRef(inv) {
    var n = function(v) {
        return String(v === null || v === void 0 ? "" : v).toUpperCase().replace(/[\s\-]/g, "");
    };
    var parts = [
        ["iban", n(inv.bank_iban)],
        ["acct", n(inv.bank_account_number)],
        ["sort", n(inv.bank_sort_code)],
        ["aba", n(inv.bank_routing_number)],
        ["swift", n(inv.bank_swift)]
    ].filter(function(p) {
        return p[1];
    });
    return parts.length ? parts.map(function(p) {
        return p[0] + ":" + p[1];
    }).join("|") : null;
}
var INVOICE_FIELDS = {
    vendor_name: "Inv_Vendor_Name",
    invoice_number: "Inv_Invoice_Number",
    invoice_date: "Inv_Invoice_Date",
    due_date: "Inv_Due_Date",
    payment_terms: "Inv_Payment_Terms",
    po_number: "Inv_PO_Number",
    bill_to: "Inv_Bill_To",
    currency: "Inv_Currency",
    subtotal: "Inv_Subtotal",
    discount: "Inv_Discount",
    tax_rate: "Inv_Tax_Rate",
    tax_amount: "Inv_Tax_Amount",
    shipping: "Inv_Shipping",
    total: "Inv_Total",
    amount_paid: "Inv_Amount_Paid",
    balance_due: "Inv_Balance_Due",
    vendor_vat_number: "Inv_Vendor_VAT_Number",
    vendor_tax_id: "Inv_Vendor_Tax_ID",
    bank_name: "Inv_Bank_Name",
    bank_account_number: "Inv_Bank_Account_Number",
    bank_sort_code: "Inv_Bank_Sort_Code",
    bank_routing_number: "Inv_Bank_Routing_Number",
    bank_iban: "Inv_Bank_IBAN",
    bank_swift: "Inv_Bank_SWIFT",
    vendor_address_street: "Inv_Vendor_Address_Street",
    vendor_address_city: "Inv_Vendor_Address_City",
    vendor_address_region: "Inv_Vendor_Address_Region",
    vendor_address_postal_code: "Inv_Vendor_Address_Postal_Code",
    vendor_address_country: "Inv_Vendor_Address_Country",
    bill_to_address_street: "Inv_Bill_To_Address_Street",
    bill_to_address_city: "Inv_Bill_To_Address_City",
    bill_to_address_region: "Inv_Bill_To_Address_Region",
    bill_to_address_postal_code: "Inv_Bill_To_Address_Postal_Code",
    bill_to_address_country: "Inv_Bill_To_Address_Country",
    remit_to_address_street: "Inv_Remit_To_Address_Street",
    remit_to_address_city: "Inv_Remit_To_Address_City",
    remit_to_address_region: "Inv_Remit_To_Address_Region",
    remit_to_address_postal_code: "Inv_Remit_To_Address_Postal_Code",
    remit_to_address_country: "Inv_Remit_To_Address_Country",
    ship_to_address_street: "Inv_Ship_To_Address_Street",
    ship_to_address_city: "Inv_Ship_To_Address_City",
    ship_to_address_region: "Inv_Ship_To_Address_Region",
    ship_to_address_postal_code: "Inv_Ship_To_Address_Postal_Code",
    ship_to_address_country: "Inv_Ship_To_Address_Country"
};
var ADDRESS_ROLES = ["vendor", "bill_to", "remit_to", "ship_to"];
var ADDRESS_PARTS = ["street", "city", "region", "postal_code", "country"];
function flattenAddresses(ex) {
    var out = {};
    Object.keys(ex || {}).forEach(function(k) {
        out[k] = ex[k];
    });
    ADDRESS_ROLES.forEach(function(role) {
        var a = out[role + "_address"];
        if (!a || typeof a !== "object" || Array.isArray(a)) {
            return;
        }
        ADDRESS_PARTS.forEach(function(part) {
            var key = role + "_address_" + part, v = a[part];
            if (out[key] !== void 0 && out[key] !== null && out[key] !== "") {
                return;
            }
            if (v === void 0 || v === null) {
                return;
            }
            var t = String(v).replace(/\s+/g, " ").trim();
            if (t) {
                out[key] = t;
            }
        });
    });
    return out;
}
var INVOICE_LINES_STORED = 40;
var DEFAULT_AUTO_APPROVE_LIMITS = { USD: 1e4, GBP: 7500, EUR: 8500, CAD: 13500, AUD: 15e3, JPY: 15e5 };
function isUnitedStates(country) {
    return /^(US|USA|UNITED STATES( OF AMERICA)?)$/i.test(String(country || "").trim());
}
function readApprovalLimits(envRows) {
    var limits = {};
    Object.keys(DEFAULT_AUTO_APPROVE_LIMITS).forEach(function(k) {
        limits[k] = DEFAULT_AUTO_APPROVE_LIMITS[k];
    });
    var legacy = readNumberSetting(envRows, "auto_approve_limit", null);
    if (legacy !== null) {
        limits.USD = legacy;
    }
    (envRows || []).forEach(function(row) {
        var p = row && row.properties || {};
        var m = /^auto_approve_limit_([A-Za-z]{3})$/.exec(String(p["Column 1"] || "").trim());
        if (!m) {
            return;
        }
        var n = readNumberSetting([row], p["Column 1"], null);
        if (n !== null) {
            limits[m[1].toUpperCase()] = n;
        }
    });
    return limits;
}
var DEFAULT_OWN_COMPANY_NAMES = [];
function readListSetting(envRows, key, fallback) {
    var value = fallback;
    (envRows || []).forEach(function(row) {
        var p = row && row.properties || {};
        if (p["Column 1"] !== key) {
            return;
        }
        var list = String(p["Column 2"] || "").split(",").map(function(x) {
            return x.trim();
        }).filter(Boolean);
        if (list.length) {
            value = list;
        }
    });
    return value;
}
function readNumberSetting(envRows, key, fallback) {
    var value = fallback;
    (envRows || []).forEach(function(row) {
        var p = row && row.properties || {};
        if (p["Column 1"] !== key) {
            return;
        }
        var s = String(p["Column 2"] === null || p["Column 2"] === void 0 ? "" : p["Column 2"]).trim();
        if (!/^\d+(\.\d+)?$/.test(s)) {
            return;
        }
        var n = parseFloat(s);
        if (isFinite(n)) {
            value = n;
        }
    });
    return value;
}
function remitToIsBillTo(ex) {
    var key = function(role) {
        var st = normaliseWord(ex[role + "_address_street"]), pc = normaliseWord(ex[role + "_address_postal_code"]);
        return st && pc ? st + "|" + pc : null;
    };
    var r = key("remit_to");
    return !!r && r === key("bill_to");
}
function billToName(billTo, street) {
    var b = String(billTo || ""), st = String(street || "").trim();
    if (!b || !st) {
        return billTo;
    }
    var at = b.toLowerCase().indexOf(st.toLowerCase());
    if (at <= 0) {
        return billTo;
    }
    var name = b.slice(0, at).replace(/[\s,;\n]+$/, "").trim();
    return name || billTo;
}
function looksLikeDocumentNumber(n) {
    var t = String(n || "").trim();
    if (!/\d/.test(t)) {
        return false;
    }
    return !new RegExp("^(" + MONTHS.join("|") + ")[a-z]*\\.?\\s+(\\d{1,2},?\\s+)?\\d{4}(\\s+(receipt|invoice|statement|bill|usage))*$", "i").test(t);
}
function shapeInvoiceRecord(ex, transcript, envRows, cls, opts) {
    ex = flattenAddresses(ex || {});
    opts = opts || {};
    var fieldState = opts.fields || null;
    hideFields(fieldState, ex);
    var learned = Array.isArray(opts.learned) ? opts.learned : [];
    var learnedField = {};
    learned.forEach(function(a) {
        if (a && a.field && a.field !== "line_items" && learnNorm(ex[a.field]) === learnNorm(a.now)) {
            learnedField[a.field] = a;
        }
    });
    var titleAsNumber = ex.invoice_number && !looksLikeDocumentNumber(ex.invoice_number) ? String(ex.invoice_number) : null;
    if (titleAsNumber) {
        ex.invoice_number = null;
    }
    ex.bill_to = billToName(ex.bill_to, ex.bill_to_address_street);
    var remitDropped = remitToIsBillTo(ex);
    if (remitDropped) {
        ADDRESS_PARTS.forEach(function(p) {
            delete ex["remit_to_address_" + p];
        });
    }
    cls = cls || {};
    var tokens = tokenise(transcript);
    var raw = tokeniseRaw(transcript);
    var floor = readFloor(envRows).floor;
    var fields = {}, confidence = {};
    Object.keys(INVOICE_FIELDS).forEach(function(k) {
        var val = ex[k];
        if (val === void 0 || val === null || val === "") {
            return;
        }
        var c = learnedField[k] ? 1 : invoiceFieldConfidence(tokens, val, k, raw);
        confidence[k] = c;
        fields[INVOICE_FIELDS[k]] = { v: val, c };
        if (learnedField[k]) {
            fields[INVOICE_FIELDS[k]].learned = { was: learnedField[k].was, times: learnedField[k].times };
        }
    });
    var allLines = ex.line_items || [];
    var shapeLine = function(l) {
        var r = invoiceLineBalances(l || {});
        return {
            description: l && l.description ? String(l.description).slice(0, 140) : "",
            quantity: parseMoney(l && l.quantity),
            unit_price: parseMoney(l && l.unit_price),
            amount: parseMoney(l && l.amount),
            expected: r ? r.expected : null,
            balances: r ? r.balances : null
        };
    };
    var lines = allLines.slice(0, INVOICE_LINES_STORED).map(shapeLine);
    fields.line_items = lines;
    var noText = !tokens.length;
    var v = validateInvoice(ex, noText ? {} : confidence, floor, {
        autoApproveLimits: readApprovalLimits(envRows),
        ownCompanyNames: readListSetting(envRows, "own_company_names", DEFAULT_OWN_COMPANY_NAMES)
    });
    if (noText) {
        v.errors.unshift({
            field: "extraction",
            code: "NO_PAGE_TEXT",
            message: "The page has no readable text, so none of the extracted values could be checked against it"
        });
        v.review_reason = v.errors[0].message;
        v.route = "needs_review";
    }
    v.checks.page_text = noText ? "f" : "p";
    applyFieldSettingsToRecord(fieldState, ex, fields, v, tokens, raw, floor, noText);
    if (v.route === "needs_review" && !v.review_reason && v.errors.length) {
        v.review_reason = v.errors[0].message;
    }
    var copied = linesFromExample(ex, opts.exampleLines, transcript);
    if (copied.length) {
        v.errors.push({
            field: "line_items",
            code: "LINE_FROM_EXAMPLE",
            message: "Line" + (copied.length === 1 ? "" : "s") + ' "' + copied.slice(0, 3).join('", "') + '" match the earlier invoice shown as an example and ' + (copied.length === 1 ? "its amount is" : "their amounts are") + " not printed on this page"
        });
        v.route = "needs_review";
        if (!v.review_reason) {
            v.review_reason = v.errors[v.errors.length - 1].message;
        }
    }
    learned.forEach(function(a) {
        if (a && (a.field === "line_items" || learnedField[a.field])) {
            v.warnings.push({ field: a.field, code: "LEARNED", message: learnedFixMessage(a) });
        }
    });
    var learnedLines = learned.filter(function(a) {
        return a && a.field === "line_items";
    });
    if (learnedLines.length) {
        fields.line_items_learned = learnedLines.map(function(a) {
            var o = { rule: a.rule, rows: a.rows, times: a.times };
            if (a.removed) {
                o.removed = a.removed;
            }
            return o;
        });
    }
    [["invoice_date", v.invoice_date_iso], ["due_date", v.due_date_iso]].forEach(function(d) {
        var f = fields[INVOICE_FIELDS[d[0]]];
        if (!f || !d[1]) {
            return;
        }
        f.iso = d[1];
        if (v.date_order && v.date_order.indexOf("assumed") === 0) {
            f.assumed = true;
        }
    });
    if (titleAsNumber) {
        v.warnings.push({ field: "invoice_number", message: 'Read "' + titleAsNumber + '" as the invoice number; that is a title, not a number, so it was left empty' });
    }
    if (remitDropped) {
        v.warnings.push({ field: "remit_to_address", message: "The remit-to address was read as the bill-to address; left out" });
    }
    if (allLines.length > lines.length) {
        v.warnings.push({ field: "line_items", message: allLines.length + " lines on the invoice; the first " + lines.length + " are shown. All were checked." });
    }
    var scored = Object.keys(confidence).map(function(k) {
        return confidence[k];
    }).filter(function(c) {
        return typeof c === "number";
    });
    return {
        doc_type: "invoice",
        summary: {
            vendor_name: ex.vendor_name || null,
            invoice_number: ex.invoice_number || null,
            document_kind: String(ex.document_kind || "invoice").toLowerCase(),
            invoice_date: v.invoice_date_iso,
            due_date: v.due_date_iso,
            currency: v.currency,
            total: parseMoney(ex.total),
            balance_due: parseMoney(ex.balance_due),
            payable: v.payable,
            invoice_key: v.invoice_key,
            bank_ref: invoiceBankRef(ex),
            paid_invoice_numbers: Array.isArray(ex.paid_invoice_numbers) ? ex.paid_invoice_numbers.map(String) : [],
            paid_invoice_keys: (Array.isArray(ex.paid_invoice_numbers) ? ex.paid_invoice_numbers : []).map(function(n) {
                return invoiceKey(ex.vendor_name, n);
            }).filter(Boolean),
            date_order: v.date_order,
            vendor_country: ex.vendor_country || null,
            bill_to_country: ex.bill_to_country || null,
            line_count: allLines.length,
            learned_fixes: learned.length,
            mean_confidence: scored.length ? Math.round(scored.reduce(function(a, b) {
                return a + b;
            }, 0) / scored.length * 1e3) / 1e3 : null,
            classification_confidence: typeof cls.classification_confidence === "number" ? cls.classification_confidence : null,
            ocr_quality: cls.ocr_quality || null,
            route: v.route
        },
        fields,
        all_line_items: allLines.length > lines.length ? allLines.map(shapeLine) : null,
        validation: {
            errors: v.errors,
            warnings: v.warnings,
            low_confidence_fields: v.low_confidence_fields,
            review_reason: v.review_reason,
            checks: v.checks
        },
        review_state: v.route === "needs_review" ? "pending" : "auto_approved"
    };
}
var AMOUNT_FIELDS = ["line_items", "subtotal", "discount", "tax_rate", "tax_amount", "shipping", "total", "amount_paid", "balance_due"];
function needsAmountsRetry(ex) {
    return invoiceTotalsFindings(ex || {}).length > 0;
}
function amountsGapHint(ex) {
    return invoiceTotalsFindings(ex || {}).map(function(d) {
        var gap = round2(Math.abs(d.difference)).toFixed(2);
        return "Your figures give a " + d.field.replace(/_/g, " ") + " of " + d.summed + ", but the page prints " + d.printed + ": " + gap + (d.difference > 0 ? " too much" : " too little") + ". Look for a line, discount, adjustment, credit, fee or tax of " + gap + " that was missed, counted twice or given the wrong sign.";
    }).join("\n");
}
function amountFigures(x) {
    var out = [];
    (x && x.line_items || []).forEach(function(l) {
        var n = parseMoney(l && l.amount);
        if (n !== null) {
            out.push(n);
        }
    });
    AMOUNT_FIELDS.forEach(function(k) {
        if (k === "line_items" || k === "tax_rate") {
            return;
        }
        var n = parseMoney(x && x[k]);
        if (n !== null) {
            out.push(n);
        }
    });
    return out;
}
function mergeAmountsRetry(ex, retry, transcript) {
    var base = ex || {};
    if (!retry || typeof retry !== "object") {
        return { ex: base, used: false };
    }
    var merged = {};
    Object.keys(base).forEach(function(k) {
        merged[k] = base[k];
    });
    AMOUNT_FIELDS.forEach(function(k) {
        if (retry[k] !== void 0) {
            merged[k] = retry[k];
        }
    });
    var hard = function(x) {
        return invoiceTotalsFindings(x).filter(function(d) {
            return !d.soft;
        }).length;
    };
    var after = invoiceTotalsFindings(merged);
    if (hard(merged) || after.length && !hard(base)) {
        return { ex: base, used: false };
    }
    if (parseMoney(merged.total) === null) {
        return { ex: base, used: false };
    }
    if (transcript !== void 0 && transcript !== null) {
        var tokens = tokenise(transcript);
        var known = amountFigures(base).map(function(n) {
            return round2(Math.abs(n));
        });
        var unprinted = amountFigures(merged).filter(function(n) {
            var a = round2(Math.abs(n));
            return a !== 0 && known.indexOf(a) === -1 && invoiceFieldConfidence(tokens, a) === null;
        });
        if (unprinted.length) {
            return { ex: base, used: false, unprinted };
        }
    }
    return { ex: merged, used: true };
}
var PAYMENT_KINDS = { receipt: true, payment_confirmation: true };
var TRUSTED_STATES = { auto_approved: true, approved: true };
function bankTrusted(p) {
    return !p || p.review_state === void 0 || p.review_state === null || !!TRUSTED_STATES[String(p.review_state)];
}
function summaryKey(s) {
    return s && invoiceKey(s.vendor_name, s.invoice_number) || s && s.invoice_key || null;
}
function summaryPaidKeys(s) {
    var nums = s && Array.isArray(s.paid_invoice_numbers) ? s.paid_invoice_numbers : null;
    if (nums) {
        return nums.map(function(n) {
            return invoiceKey(s.vendor_name, n);
        }).filter(Boolean);
    }
    return s && s.paid_invoice_keys || [];
}
function keyNumber(key) {
    var k = String(key || "");
    var i = k.indexOf("|");
    return i === -1 ? "" : k.slice(i + 1);
}
function keyVendor(key) {
    var k = String(key || "");
    var i = k.indexOf("|");
    return i === -1 ? "" : k.slice(0, i);
}
function nearDuplicate(c, s, key, sKey) {
    if (!keyVendor(key) || keyVendor(key) !== keyVendor(sKey)) {
        return false;
    }
    if (!c.currency || c.currency !== s.currency || typeof c.total !== "number" || typeof s.total !== "number") {
        return false;
    }
    if (Math.abs(c.total - s.total) > MONEY_TOLERANCE || c.total === 0) {
        return false;
    }
    var sameDate = !!c.invoice_date && c.invoice_date === s.invoice_date;
    var a = keyNumber(key), b = keyNumber(sKey);
    var sameNumberFolded = !!a && !!b && foldLookalikes(a) === foldLookalikes(b);
    return sameDate || sameNumberFolded;
}
function priorFindings(current, priors, selfId) {
    var c = current || {};
    var key = summaryKey(c);
    var kind = String(c.document_kind || "invoice");
    var others = (priors || []).filter(function(p) {
        return p && p.summary && p.drive_item_id !== selfId && p.review_state !== "withdrawn";
    });
    var out = {
        duplicates: [],
        possible_duplicates: [],
        paid_by: null,
        bank_changed_from: null,
        bank_new: false,
        vendor_new: false,
        payments: [],
        credits: [],
        paid_amount: null,
        credited_amount: null,
        balance_owed: null,
        credit_for: [],
        open_invoices: [],
        net_owed: null
    };
    if (!key) {
        return out;
    }
    var sameMoney = function(s) {
        return s && typeof s.total === "number" && s.currency && s.currency === c.currency ? Math.abs(s.total) : null;
    };
    var names = function(s) {
        return summaryKey(s) === key || summaryPaidKeys(s).indexOf(key) !== -1;
    };
    if (kind === "credit_note") {
        var vendorKey = keyVendor(key);
        var invoices = others.filter(function(p) {
            var k = String(p.summary.document_kind || "invoice");
            return !PAYMENT_KINDS[k] && k !== "credit_note" && keyVendor(summaryKey(p.summary)) === vendorKey;
        });
        var credited = summaryPaidKeys(c);
        var linked = invoices.filter(function(p) {
            return credited.indexOf(summaryKey(p.summary)) !== -1;
        });
        var open = linked.length ? [] : invoices.filter(function(p) {
            var pk = summaryKey(p.summary);
            var settled = others.some(function(q) {
                return PAYMENT_KINDS[String(q.summary.document_kind)] && (summaryKey(q.summary) === pk || summaryPaidKeys(q.summary).indexOf(pk) !== -1);
            });
            return p.summary.payable !== false && p.review_state !== "rejected" && !settled;
        });
        var against = linked.length ? linked : open;
        var row = function(p) {
            return { file: p.file_name || p.drive_item_id, invoice_number: p.summary.invoice_number || null, total: sameMoney(p.summary) };
        };
        out.credit_for = linked.map(row);
        out.open_invoices = open.slice(0, 10).map(row);
        var owed = against.map(function(p) {
            return sameMoney(p.summary);
        });
        if (against.length && typeof c.total === "number" && owed.every(function(n) {
            return n !== null;
        })) {
            out.net_owed = round2(owed.reduce(function(a, b) {
                return a + b;
            }, 0) - Math.abs(c.total));
        }
    }
    if (!PAYMENT_KINDS[kind] && kind !== "credit_note") {
        var amountKey = keyNumber(key) && c.currency && typeof c.total === "number" ? keyNumber(key) + "|" + c.currency + "|" + c.total : null;
        others.forEach(function(p) {
            var s = p.summary;
            var sKind = String(s.document_kind || "invoice");
            if (PAYMENT_KINDS[sKind]) {
                if (names(s)) {
                    if (!out.paid_by) {
                        out.paid_by = p.file_name || p.drive_item_id;
                    }
                    out.payments.push({ file: p.file_name || p.drive_item_id, amount: sameMoney(s) });
                }
                return;
            }
            if (sKind === "credit_note") {
                if (summaryPaidKeys(s).indexOf(key) !== -1) {
                    out.credits.push({ file: p.file_name || p.drive_item_id, amount: sameMoney(s) });
                }
                return;
            }
            var sKey = summaryKey(s);
            var pAmount = keyNumber(sKey) && s.currency && typeof s.total === "number" ? keyNumber(sKey) + "|" + s.currency + "|" + s.total : null;
            if (sKey === key || amountKey && pAmount === amountKey) {
                out.duplicates.push(p.file_name || p.drive_item_id);
            } else if (nearDuplicate(c, s, key, sKey)) {
                out.possible_duplicates.push(p.file_name || p.drive_item_id);
            }
        });
    }
    var sum = function(list) {
        return list.every(function(x) {
            return x.amount !== null;
        }) ? round2(list.reduce(function(a, x) {
            return a + x.amount;
        }, 0)) : null;
    };
    if (out.payments.length) {
        out.paid_amount = sum(out.payments);
    }
    if (out.credits.length) {
        out.credited_amount = sum(out.credits);
    }
    if ((out.payments.length || out.credits.length) && typeof c.total === "number" && (!out.payments.length || out.paid_amount !== null) && (!out.credits.length || out.credited_amount !== null)) {
        out.balance_owed = round2(Math.abs(c.total) - (out.paid_amount || 0) - (out.credited_amount || 0));
    }
    if (c.bank_ref) {
        var vendor = keyVendor(key);
        var known = others.filter(function(p) {
            return keyVendor(summaryKey(p.summary)) === vendor && p.summary.bank_ref && bankTrusted(p);
        });
        if (!known.length) {
            out.bank_new = c.payable !== false;
        } else if (!known.some(function(p) {
            return p.summary.bank_ref === c.bank_ref;
        })) {
            known.sort(function(a, b) {
                return String(b.summary.invoice_date || "").localeCompare(String(a.summary.invoice_date || ""));
            });
            out.bank_changed_from = known[0].file_name || known[0].drive_item_id;
        }
    }
    if (c.payable !== false && !PAYMENT_KINDS[kind] && kind !== "credit_note" && !out.bank_new) {
        var vendorNow = keyVendor(key);
        out.vendor_new = vendorNow !== "" && !others.some(function(p) {
            return keyVendor(summaryKey(p.summary)) === vendorNow && p.review_state !== "rejected" && bankTrusted(p);
        });
    }
    return out;
}
function applyPriorFindings(record, priors, selfId, opts) {
    var r = JSON.parse(JSON.stringify(record || {}));
    r.summary = r.summary || {};
    r.validation = r.validation || {};
    var errors = r.validation.errors = r.validation.errors || [];
    var f = priorFindings(r.summary, priors, selfId);
    if (f.duplicates.length) {
        errors.push({
            field: "invoice_number",
            code: "DUPLICATE_INVOICE",
            value: String(r.summary.invoice_number || ""),
            message: "Already on file as " + f.duplicates.join(", ") + " \u2014 do not pay twice"
        });
    } else if (f.possible_duplicates.length) {
        errors.push({
            field: "invoice_number",
            code: "POSSIBLE_DUPLICATE",
            value: String(r.summary.invoice_number || ""),
            message: "Same vendor and amount as " + f.possible_duplicates.join(", ") + " with a number that reads differently \u2014 check it is not the same bill"
        });
    }
    var cur = r.summary.currency ? " " + r.summary.currency : "";
    var settledOnFile = f.balance_owed !== null && f.balance_owed <= MONEY_TOLERANCE;
    var files = function(list2) {
        return list2.map(function(x) {
            return x.file;
        }).join(", ");
    };
    if (f.paid_by && (settledOnFile || f.balance_owed === null)) {
        errors.push({
            field: "invoice_number",
            code: "ALREADY_PAID",
            value: String(r.summary.invoice_number || ""),
            message: "A receipt for this invoice is already on file (" + files(f.payments) + ")" + (f.credits.length ? ", and a credit note (" + files(f.credits) + ")" : "")
        });
    } else if (f.paid_by) {
        errors.push({
            field: "invoice_number",
            code: "PARTLY_PAID",
            value: String(f.balance_owed),
            message: "Partly paid: " + f.paid_amount + cur + " paid by " + files(f.payments) + (f.credits.length ? " and " + f.credited_amount + cur + " credited by " + files(f.credits) : "") + "; " + f.balance_owed + cur + " of " + Math.abs(r.summary.total) + cur + " is still owed"
        });
    } else if (f.credits.length) {
        errors.push({
            field: "invoice_number",
            code: "CREDIT_NOTE_ON_FILE",
            value: String(f.balance_owed),
            message: "A credit note is on file against this invoice (" + files(f.credits) + ")" + (f.balance_owed !== null ? "; net to pay " + f.balance_owed + cur : " \u2014 check the net amount before paying")
        });
    }
    var warnings = r.validation.warnings = r.validation.warnings || [];
    if (f.credit_for.length || f.open_invoices.length) {
        var list = f.credit_for.length ? f.credit_for : f.open_invoices;
        warnings.push({ field: "credit_for", message: (f.credit_for.length ? "Credits " : "Not linked to an invoice; open invoices from this vendor: ") + list.map(function(x) {
            return (x.invoice_number || x.file) + (x.total !== null ? " (" + x.total + cur + ")" : "");
        }).join(", ") + (f.net_owed !== null ? ". Net owed after this credit: " + f.net_owed + cur : "") });
    }
    if (f.bank_changed_from) {
        errors.push({
            field: "bank_details",
            code: "BANK_DETAILS_CHANGED",
            message: "Bank details differ from " + f.bank_changed_from + " \u2014 confirm with the vendor on a known number before paying"
        });
    }
    if (f.bank_new) {
        errors.push({
            field: "bank_details",
            code: "NEW_BANK_DETAILS",
            message: "First bank details on file for " + (r.summary.vendor_name || "this vendor") + " \u2014 confirm them with the vendor on a known number before paying"
        });
    }
    if (f.vendor_new && !(opts && opts.history)) {
        errors.push({
            field: "vendor_name",
            code: "NEW_VENDOR",
            message: "First bill from " + (r.summary.vendor_name || "this vendor") + " \u2014 nothing from them has been approved yet, so a person checks the vendor is real before it is paid"
        });
    }
    r.summary.prior_findings = f;
    var checks = r.validation.checks = r.validation.checks && typeof r.validation.checks === "object" ? r.validation.checks : {};
    var heldBy = function(codes) {
        return errors.some(function(e) {
            return codes.indexOf(e.code) !== -1;
        }) ? "f" : "p";
    };
    var kindNow = String(r.summary.document_kind || "invoice");
    if (summaryKey(r.summary) && !PAYMENT_KINDS[kindNow] && kindNow !== "credit_note") {
        checks.duplicate = heldBy(["DUPLICATE_INVOICE", "POSSIBLE_DUPLICATE"]);
        checks.paid = heldBy(["ALREADY_PAID", "PARTLY_PAID", "CREDIT_NOTE_ON_FILE"]);
    }
    if (summaryKey(r.summary) && r.summary.bank_ref) {
        checks.bank = heldBy(["BANK_DETAILS_CHANGED", "NEW_BANK_DETAILS"]);
    }
    var heldFor = { DUPLICATE_INVOICE: 1, POSSIBLE_DUPLICATE: 1, ALREADY_PAID: 1, PARTLY_PAID: 1, CREDIT_NOTE_ON_FILE: 1, BANK_DETAILS_CHANGED: 1, NEW_BANK_DETAILS: 1, NEW_VENDOR: 1 };
    if (errors.some(function(e) {
        return heldFor[e.code];
    })) {
        r.review_state = "pending";
        r.summary.route = "needs_review";
        r.validation.review_reason = (errors.filter(function(e) {
            return heldFor[e.code];
        })[0] || errors[0]).message;
    }
    return r;
}
function recheckAfterWrite(record, rows, selfId, selfRow) {
    var earlier = (rows || []).filter(function(r) {
        return r && Number(r.row_id) < Number(selfRow);
    });
    return applyPriorFindings(record, earlier, selfId);
}
function backfillPriorFindings(rows) {
    var ordered = (rows || []).slice().sort(function(a, b) {
        return Number(a.row_id) - Number(b.row_id);
    });
    var changes = [];
    var effective = {};
    var asPrior = function(r) {
        return {
            drive_item_id: r.drive_item_id,
            file_name: r.file_name,
            summary: r.summary,
            review_state: effective[r.row_id] !== void 0 ? effective[r.row_id] : r.review_state
        };
    };
    ordered.forEach(function(row, i) {
        if (row.review_state !== "auto_approved") {
            return;
        }
        var before = ordered.slice(0, i);
        var laterReceipts = ordered.slice(i + 1).filter(function(r) {
            return r.summary && PAYMENT_KINDS[String(r.summary.document_kind || "invoice")];
        });
        var rec = { summary: row.summary, validation: row.validation || { errors: [] }, review_state: row.review_state };
        var out = applyPriorFindings(rec, before.concat(laterReceipts).map(asPrior), row.drive_item_id, { history: true });
        if (out.review_state !== row.review_state) {
            effective[row.row_id] = out.review_state;
            changes.push({ row_id: row.row_id, drive_item_id: row.drive_item_id, file_name: row.file_name, record: out });
        }
    });
    return changes;
}
function backfillApprovalLimits(rows, envRows) {
    var limits = readApprovalLimits(envRows);
    var changes = [];
    (rows || []).forEach(function(row) {
        var s = row && row.summary;
        if (!s || row.review_state !== "auto_approved" || s.payable === false) {
            return;
        }
        var total = parseMoney(s.total), limit = limits[s.currency];
        if (total === null || typeof limit !== "number" || total <= limit) {
            return;
        }
        var r = JSON.parse(JSON.stringify({ summary: s, validation: row.validation || { errors: [] } }));
        r.validation.errors = r.validation.errors || [];
        var message = "Total " + total + " " + s.currency + " is over the auto-approval limit of " + limit + " " + s.currency;
        r.validation.errors.push({ field: "total", code: "OVER_APPROVAL_LIMIT", value: String(total), message });
        r.validation.review_reason = message;
        r.summary.route = "needs_review";
        r.review_state = "pending";
        changes.push({ row_id: row.row_id, drive_item_id: row.drive_item_id, file_name: row.file_name, record: r });
    });
    return changes;
}
var LOOKALIKE = { "0": "o", "1": "l", "i": "l", "|": "l", "5": "s", "8": "b", "2": "z" };
function foldLookalikes(s) {
    return String(s || "").toLowerCase().split("").map(function(c) {
        return LOOKALIKE[c] || c;
    }).join("");
}
var TEXT_LAYER_MIN_AGREEMENT = 0.6;
var TEXT_LAYER_CONFIDENCE = 0.99;
function correctFromTextLayer(evidence, rawText) {
    var ev = JSON.parse(JSON.stringify(evidence || {}));
    var text = Array.isArray(rawText) ? rawText.join("\n") : String(rawText || "");
    var report = { used: false, agreement: 0, words: 0, confirmed: 0, corrected: 0 };
    var layer = text.split(/\s+/).filter(Boolean);
    if (!layer.length) {
        return { evidence: ev, report };
    }
    var exact = {}, byFold = {};
    layer.forEach(function(t) {
        exact[t] = true;
        var f = foldLookalikes(t);
        byFold[f] = byFold[f] || {};
        byFold[f][t] = true;
    });
    var all = [];
    (ev.pages || []).forEach(function(p) {
        (p.blocks || []).forEach(function(b) {
            (b.lines || []).forEach(function(l) {
                (l.words || []).forEach(function(w) {
                    if (w && w.text) {
                        all.push(w);
                    }
                });
            });
        });
    });
    report.words = all.length;
    if (!all.length) {
        return { evidence: ev, report };
    }
    var agree = all.filter(function(w) {
        return exact[w.text];
    }).length;
    report.agreement = Math.round(agree / all.length * 1e3) / 1e3;
    if (report.agreement < TEXT_LAYER_MIN_AGREEMENT) {
        return { evidence: ev, report };
    }
    report.used = true;
    function spell(t) {
        if (exact[t]) {
            return t;
        }
        if (String(t).length < 3) {
            return null;
        }
        var c = Object.keys(byFold[foldLookalikes(t)] || {});
        return c.length === 1 ? c[0] : null;
    }
    all.forEach(function(w) {
        var s = spell(w.text);
        if (s === null) {
            return;
        }
        if (s !== w.text) {
            w.text = s;
            report.corrected++;
        } else {
            report.confirmed++;
        }
        w.confidence = Math.max(typeof w.confidence === "number" ? w.confidence : 0, TEXT_LAYER_CONFIDENCE);
        w.textLayer = true;
    });
    function respell(str) {
        return String(str || "").split(/(\s+)/).map(function(t) {
            return /^\s*$/.test(t) ? t : spell(t) || t;
        }).join("");
    }
    (ev.pages || []).forEach(function(p) {
        (p.blocks || []).forEach(function(b) {
            (b.lines || []).forEach(function(l) {
                if ((l.words || []).some(function(w) {
                    return w && w.textLayer;
                })) {
                    l.text = l.words.map(function(w) {
                        return w.text;
                    }).join(" ");
                }
            });
            (b.table || []).forEach(function(row) {
                (row || []).forEach(function(c) {
                    if (c && c.text) {
                        c.text = respell(c.text);
                    }
                });
            });
        });
    });
    (ev.formFields || []).forEach(function(f) {
        if (f && f.key && f.key.text) {
            f.key.text = respell(f.key.text);
        }
        if (f && f.value && f.value.text) {
            f.value.text = respell(f.value.text);
        }
    });
    return { evidence: ev, report };
}
var TEXT_LAYER_MAX_CHARS = 2e4;
function textLayerFor(rawText, report) {
    if (!report || !report.used) {
        return "";
    }
    var text = Array.isArray(rawText) ? rawText.join("\n") : String(rawText || "");
    return text.trim().slice(0, TEXT_LAYER_MAX_CHARS);
}
function withTextLayer(transcript, layer) {
    var t = String(transcript || "");
    var words = String(layer || "").split(/\s+/).filter(Boolean);
    if (!words.length) {
        return t;
    }
    var mark = "<?" + Math.round(TEXT_LAYER_CONFIDENCE * 100) + ">";
    return t + "\n\n===== PDF TEXT LAYER =====\n" + words.map(function(w) {
        return w + mark;
    }).join(" ");
}
function humanCorrections(fields) {
    var f = fields;
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e) {
            f = null;
        }
    }
    if (!f || typeof f !== "object" || Array.isArray(f)) {
        return [];
    }
    var byName = {};
    Object.keys(INVOICE_FIELDS).forEach(function(k) {
        byName[INVOICE_FIELDS[k]] = k;
    });
    var empty = function(x) {
        return x === null || x === void 0 || String(x).trim() === "";
    };
    var out = [];
    Object.keys(f).forEach(function(name) {
        var e = f[name];
        if (!e || typeof e !== "object" || e.by !== "human" || !byName[name]) {
            return;
        }
        var was = e.was, now = e.v;
        if (empty(was) && empty(now)) {
            return;
        }
        var a = parseMoney(was), b = parseMoney(now);
        if (!empty(was) && !empty(now) && (String(was).trim() === String(now).trim() || (typeof was === "number" || typeof now === "number") && a !== null && a === b)) {
            return;
        }
        out.push({ field: byName[name], was: empty(was) ? null : was, now: empty(now) ? null : now });
    });
    return out;
}
function humanBoxes(fields) {
    var f = fields;
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e) {
            f = null;
        }
    }
    if (!f || typeof f !== "object" || Array.isArray(f)) {
        return [];
    }
    var byName = {};
    Object.keys(INVOICE_FIELDS).forEach(function(k) {
        byName[INVOICE_FIELDS[k]] = k;
    });
    var out = [];
    Object.keys(f).forEach(function(name) {
        var e = f[name];
        if (!e || typeof e !== "object" || e.bb !== "human" || !byName[name] || !e.b || typeof e.b.top !== "number") {
            return;
        }
        out.push({ field: byName[name], box: e.b });
    });
    return out;
}
function boxPlace(b) {
    var r5 = function(n) {
        return Math.round(n * 20) * 5;
    };
    return "on page " + (b.page || 1) + ", about " + r5(b.top + b.height / 2) + "% down and " + r5(b.left) + "% across";
}
function humanConfirmations(fields) {
    var f = fields;
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e) {
            f = null;
        }
    }
    if (!f || typeof f !== "object" || Array.isArray(f)) {
        return [];
    }
    var byName = {};
    Object.keys(INVOICE_FIELDS).forEach(function(k) {
        byName[INVOICE_FIELDS[k]] = k;
    });
    var out = [];
    Object.keys(f).forEach(function(name) {
        var e = f[name];
        if (!e || typeof e !== "object" || e.ok !== "human" || e.by === "human" || !byName[name]) {
            return;
        }
        out.push({ field: byName[name], confidence: typeof e.oc === "number" ? e.oc : null });
    });
    return out;
}
var LINES_REVIEW_FIELD = "Inv_Line_Items_Review";
function humanLineCorrection(fields) {
    var f = fields;
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e2) {
            f = null;
        }
    }
    var e = f && typeof f === "object" && !Array.isArray(f) ? f[LINES_REVIEW_FIELD] : null;
    if (!e || typeof e !== "object" || e.by !== "human" || !e.was || !e.v) {
        return null;
    }
    var was = { count: Number(e.was.count) || 0, sum: round2(Number(e.was.sum) || 0) };
    var now = { count: Number(e.v.count) || 0, sum: round2(Number(e.v.sum) || 0) };
    if (was.count === now.count && was.sum === now.sum && !e.edited) {
        return null;
    }
    return { was, now };
}
function lineCorrectionShape(x) {
    if (x.now.count > x.was.count) {
        return "line items had billed lines missed: include every billed line on every page";
    }
    if (x.now.count < x.was.count) {
        return "line items included rows that are not billed lines: leave out subtotal, tax, total and section rows";
    }
    if (x.now.sum !== x.was.sum) {
        return "line items had line amounts misread: copy each line's amount column as printed";
    }
    return "line items had descriptions or quantities corrected: copy each line as printed";
}
function correctionShape(field, was, now) {
    var label = field.replace(/_/g, " ");
    var empty = function(x) {
        return x === null || x === void 0 || String(x).trim() === "";
    };
    if (empty(was) && !empty(now)) {
        return "was left empty, but it is printed: look for it";
    }
    if (!empty(was) && empty(now)) {
        return "was filled in where the invoice prints none: leave it null";
    }
    if (BANK_FIELDS[field]) {
        return "was corrected: copy it in full from the vendor's own remittance details, never the customer's";
    }
    if (field === "invoice_date" || field === "due_date") {
        var orders = [true, false];
        for (var i = 0; i < orders.length; i++) {
            var w = parseInvoiceDate(was, orders[i]), nw = parseInvoiceDate(now, orders[i]);
            var other = parseInvoiceDate(was, !orders[i]);
            if (w && nw && w.iso === nw.iso) {
                return "was reformatted: copy the date exactly as printed";
            }
            if (other && nw && other.iso === nw.iso && w && w.iso !== nw.iso) {
                return "had its day and month read the wrong way round";
            }
        }
        return "was taken from a different printed date: check which date is the " + label;
    }
    if (AMOUNT_FIELDS.indexOf(field) !== -1) {
        var a = parseMoney(was), b = parseMoney(now);
        if (a !== null && b !== null) {
            if (a !== 0 && a === -b) {
                return "had the wrong sign";
            }
            var ratio = a !== 0 ? Math.abs(b / a) : 0;
            var scaled = [10, 100, 1e3, 0.1, 0.01, 1e-3].some(function(r) {
                return Math.abs(ratio - r) < r * 1e-6;
            });
            if (scaled) {
                return "had its decimal point or thousands separator misread";
            }
            var digits = function(n) {
                return String(Math.abs(n).toFixed(2)).replace(/\D/g, "").split("").sort().join("");
            };
            if (digits(a) === digits(b)) {
                return "had digits misread or swapped";
            }
            return "was a different printed figure: check which figure is the " + label;
        }
    }
    var na = normaliseWord(was), nb = normaliseWord(now);
    if (na && na === nb) {
        return "was copied with different spacing, punctuation or case: copy it exactly as printed";
    }
    if (na && nb.indexOf(na) !== -1) {
        return "had part of it dropped: copy the whole value as printed";
    }
    if (nb && na.indexOf(nb) !== -1) {
        return "had extra text included: copy only the " + label;
    }
    if (na && foldLookalikes(na) === foldLookalikes(nb)) {
        return "had look-alike characters misread (O/0, I/l/1, S/5, B/8)";
    }
    if (field === "vendor_name") {
        return "was read as the wrong company: the vendor is the one issuing the invoice";
    }
    if (field === "currency") {
        return "was the wrong currency: check the printed symbol or code";
    }
    return "was a different value: check which printed value is the " + label;
}
var VENDOR_MEMORY_MAX_CHARS = 3e3;
function promptSafeName(name) {
    return String(name || "").replace(/[\u0000-\u001f]+/g, " ").replace(/\{\$/g, "{ $").replace(/-{2,}/g, "-").replace(/\s+/g, " ").trim().slice(0, 80);
}
function vendorMemory(rows, maxChars) {
    var cap = typeof maxChars === "number" ? maxChars : VENDOR_MEMORY_MAX_CHARS;
    var byVendor = {};
    (rows || []).forEach(function(r) {
        var s = r && r.summary_json;
        if (typeof s === "string") {
            try {
                s = JSON.parse(s);
            } catch (e) {
                s = null;
            }
        }
        s = s || {};
        var fixes = humanCorrections(r && r.human_fields);
        var marked = humanBoxes(r && r.human_fields);
        var confirmed = humanConfirmations(r && r.human_fields);
        var lineFix = humanLineCorrection(r && r.human_fields);
        var vendor = s.vendor_name;
        fixes.forEach(function(x) {
            if (x.field === "vendor_name" && x.now) {
                vendor = x.now;
            }
        });
        var key = companyKey(vendor);
        if (!key) {
            return;
        }
        var v = byVendor[key] || (byVendor[key] = { name: vendor, reviewed: 0, at: 0, nameAt: -1, shapes: {} });
        var at = Date.parse(r.processed_at) || 0;
        if (at >= v.nameAt) {
            v.name = vendor;
            v.nameAt = at;
        }
        if (r.review_state === "approved" || r.review_state === "rejected") {
            v.reviewed++;
        }
        fixes.forEach(function(x) {
            var line = x.field.replace(/_/g, " ") + " " + correctionShape(x.field, x.was, x.now);
            v.shapes[line] = (v.shapes[line] || 0) + 1;
            if (at > v.at) {
                v.at = at;
            }
        });
        if (lineFix) {
            var ll = lineCorrectionShape(lineFix);
            v.shapes[ll] = (v.shapes[ll] || 0) + 1;
            if (at > v.at) {
                v.at = at;
            }
        }
        confirmed.forEach(function(x) {
            var line = x.field.replace(/_/g, " ") + " was read with low confidence but was correct, as a reviewer confirmed";
            v.shapes[line] = (v.shapes[line] || 0) + 1;
            if (at > v.at) {
                v.at = at;
            }
        });
        marked.forEach(function(x) {
            var line = x.field.replace(/_/g, " ") + " is printed " + boxPlace(x.box) + ", as a reviewer marked it";
            v.shapes[line] = (v.shapes[line] || 0) + 1;
            if (at > v.at) {
                v.at = at;
            }
        });
    });
    var vendors = Object.keys(byVendor).map(function(k) {
        return byVendor[k];
    }).filter(function(v) {
        return Object.keys(v.shapes).length;
    }).sort(function(a, b) {
        return b.at - a.at;
    });
    var text = "", used = 0, count = 0;
    vendors.forEach(function(v) {
        var name = promptSafeName(v.name);
        var block = "WHAT REVIEWERS HAVE FOUND ON INVOICES FROM " + name + ". Use only if this invoice is from " + name + ". These describe past reads, never values to copy.\n";
        Object.keys(v.shapes).sort(function(a, b) {
            return v.shapes[b] - v.shapes[a] || (a < b ? -1 : 1);
        }).forEach(function(line) {
            block += "- The " + line + " (" + v.shapes[line] + " of " + Math.max(v.reviewed, v.shapes[line]) + " reviewed invoices).\n";
        });
        block += "\n";
        if (text.length + block.length > cap) {
            return;
        }
        text += block;
        used++;
        count += Object.keys(v.shapes).reduce(function(n, l) {
            return n + v.shapes[l];
        }, 0);
    });
    return { text, vendors: used, corrections: count };
}
var LEARN_MIN_TIMES = 3;
var LEARNED_FIELDS = ["vendor_name", "bill_to", "payment_terms"].concat(
    ["vendor", "bill_to", "remit_to", "ship_to"].reduce(function(out, r) {
        return out.concat(ADDRESS_PARTS.map(function(p) {
            return r + "_address_" + p;
        }));
    }, [])
);
function learnNorm(v) {
    return v === null || v === void 0 ? "" : String(v).trim().replace(/\s+/g, " ").toLowerCase();
}
function looseVendorKey(v) {
    return learnNorm(v).replace(/[^a-z0-9]/g, "");
}
function linePattern(description) {
    return learnNorm(description).replace(/[0-9]+/g, "#").replace(/[^a-z#]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}
function compactLine(l) {
    return [
        String(l && l.description || "").slice(0, 80),
        l ? l.quantity === void 0 ? null : l.quantity : null,
        l ? l.unit_price === void 0 ? null : l.unit_price : null,
        l ? l.amount === void 0 ? null : l.amount : null
    ];
}
function lineFromCompact(c) {
    return Array.isArray(c) ? { description: c[0], quantity: c[1], unit_price: c[2], amount: c[3] } : c || {};
}
function listedRow(e) {
    var p = e && e.properties || {};
    var f = null;
    try {
        f = p["KA4QOA-PX5KWB"] ? JSON.parse(p["KA4QOA-PX5KWB"]) : null;
    } catch (x) {
        f = null;
    }
    if (!f || typeof f !== "object" || Array.isArray(f)) {
        f = null;
    }
    var state = p["NGVEEZ-QZYAXK"] || null;
    var human = null, party = null, linesReview = null, patterns = null;
    if (f) {
        Object.keys(f).forEach(function(k) {
            if (f[k] && typeof f[k] === "object" && (f[k].by === "human" || f[k].bb === "human" || f[k].ok === "human")) {
                (human = human || {})[k] = f[k];
            }
        });
        if (state === "approved" || state === "rejected" || human) {
            LEARNED_FIELDS.forEach(function(k) {
                var e2 = f[INVOICE_FIELDS[k]];
                if (!e2 || typeof e2 !== "object") {
                    return;
                }
                var keep = { v: e2.v === void 0 ? null : e2.v };
                ["by", "was", "learned"].forEach(function(x) {
                    if (e2[x] !== void 0) {
                        keep[x] = e2[x];
                    }
                });
                (party = party || {})[INVOICE_FIELDS[k]] = keep;
            });
            var review = f[LINES_REVIEW_FIELD];
            if (review && review.by === "human" && Array.isArray(f.line_items_was) && Array.isArray(f.line_items)) {
                linesReview = { was: f.line_items_was.slice(0, 60).map(compactLine), now: f.line_items.slice(0, 60).map(compactLine) };
            }
            if (state === "approved" && Array.isArray(f.line_items)) {
                var seen = {};
                patterns = [];
                f.line_items.forEach(function(l) {
                    var pt = linePattern(l && l.description);
                    if (pt && !seen[pt] && patterns.length < 40) {
                        seen[pt] = 1;
                        patterns.push(pt);
                    }
                });
            }
        }
    }
    var out = {
        id: e && e.id,
        drive_item_id: p["9WE8YL-EPJAO3"] || null,
        file_name: p["WWO2NY-WRVEGO"] || null,
        summary_json: p["MYO6LG-5WW64X"] || null,
        processed_at: p["W2WWD3-ZPLB2B"] || null,
        review_state: state,
        human_fields: human
    };
    if (party) {
        out.party = party;
    }
    if (linesReview) {
        out.lines_review = linesReview;
    }
    if (patterns) {
        out.line_patterns = patterns;
    }
    return out;
}
function readOf(f) {
    if (!f || typeof f !== "object") {
        return f;
    }
    if (f.learned && typeof f.learned === "object") {
        return f.learned.was;
    }
    return f.by === "human" ? f.was : f.v;
}
function rowReadVendor(r) {
    var f = r && r.party && r.party.Inv_Vendor_Name;
    if (f) {
        return readOf(f);
    }
    var s = r && r.summary_json;
    if (typeof s === "string") {
        try {
            s = JSON.parse(s);
        } catch (e) {
            s = null;
        }
    }
    return s && s.vendor_name;
}
function fieldObservation(r, name) {
    var f = r && r.party && r.party[name];
    if (!f) {
        return null;
    }
    var read = readOf(f);
    if (!learnNorm(read)) {
        return null;
    }
    if (f.by === "human" && learnNorm(f.v) !== learnNorm(read)) {
        return { read, outcome: "changed", to: f.v };
    }
    if (f.learned && f.by !== "human") {
        return null;
    }
    if (r.review_state === "approved") {
        return { read, outcome: "kept" };
    }
    return null;
}
function lineEdits(review) {
    var was = (review && review.was || []).map(lineFromCompact);
    var now = (review && review.now || []).map(lineFromCompact);
    var key = function(l) {
        var a = parseMoney(l.amount);
        return linePattern(l.description) + "|" + (a === null ? "" : a);
    };
    var pool = {};
    now.forEach(function(l, i) {
        var k = key(l);
        (pool[k] = pool[k] || []).push(i);
    });
    var used = {}, removed = [];
    was.forEach(function(l, i) {
        var k = key(l);
        if (pool[k] && pool[k].length) {
            used[pool[k].shift()] = 1;
        } else {
            removed.push(i);
        }
    });
    var added = now.filter(function(l, i) {
        return !used[i];
    });
    var addedPatterns = {};
    added.forEach(function(l) {
        addedPatterns[linePattern(l.description)] = 1;
    });
    var out = { removed: {}, added: addedPatterns, merged: false, swapped: false };
    removed.forEach(function(i) {
        var l = was[i], pt = linePattern(l.description);
        if (parseMoney(l.amount) === null && i > 0 && learnNorm(l.description)) {
            var prev = learnNorm(was[i - 1].description), mine = learnNorm(l.description);
            var joined = now.some(function(n) {
                var d = learnNorm(n.description);
                return d.indexOf(prev) !== -1 && d.indexOf(mine) !== -1;
            });
            if (joined) {
                out.merged = true;
                return;
            }
        }
        if (pt && !addedPatterns[pt]) {
            out.removed[pt] = 1;
        }
    });
    was.forEach(function(w) {
        var q = parseMoney(w.quantity), u = parseMoney(w.unit_price), a = parseMoney(w.amount);
        if (q === null || u === null || q === u) {
            return;
        }
        if (now.some(function(n) {
            return parseMoney(n.amount) === a && parseMoney(n.quantity) === u && parseMoney(n.unit_price) === q;
        })) {
            out.swapped = true;
        }
    });
    return out;
}
function learnedFixes(rows) {
    var byVendor = {};
    (rows || []).forEach(function(r) {
        if (!r || r.review_state === "withdrawn") {
            return;
        }
        var key = looseVendorKey(rowReadVendor(r));
        if (!key) {
            return;
        }
        (byVendor[key] = byVendor[key] || []).push(r);
    });
    var out = { v: 1, fields: {}, lines: {}, names: {} };
    var passes = function(times, against) {
        return times >= LEARN_MIN_TIMES && (against === 0 || times > 3 * against);
    };
    Object.keys(byVendor).forEach(function(vk) {
        var list = byVendor[vk];
        LEARNED_FIELDS.forEach(function(k) {
            var name = INVOICE_FIELDS[k], byFrom = {};
            list.forEach(function(r) {
                var o = fieldObservation(r, name);
                if (!o) {
                    return;
                }
                var from = learnNorm(o.read);
                var b = byFrom[from] = byFrom[from] || { seen: 0, to: {} };
                b.seen++;
                if (o.outcome === "changed") {
                    var t = learnNorm(o.to);
                    var tb = b.to[t] = b.to[t] || { n: 0, latest: null, at: "" };
                    tb.n++;
                    var at = String(r.processed_at || "");
                    if (tb.latest === null || at >= tb.at) {
                        tb.latest = o.to;
                        tb.at = at;
                    }
                }
            });
            Object.keys(byFrom).forEach(function(from) {
                var b = byFrom[from], best = null;
                Object.keys(b.to).forEach(function(t) {
                    if (!best || b.to[t].n > best.n) {
                        best = b.to[t];
                    }
                });
                if (!best) {
                    return;
                }
                var against = b.seen - best.n;
                if (!passes(best.n, against)) {
                    return;
                }
                var fv = out.fields[vk] = out.fields[vk] || {};
                (fv[name] = fv[name] || {})[from] = { to: String(best.latest), times: best.n, against };
            });
        });
        var drop = {}, dropBack = {}, merged = 0, swapped = 0, kept = {};
        list.forEach(function(r) {
            if (r.lines_review) {
                var ed = lineEdits(r.lines_review);
                Object.keys(ed.removed).forEach(function(pt) {
                    drop[pt] = (drop[pt] || 0) + 1;
                });
                Object.keys(ed.added).forEach(function(pt) {
                    dropBack[pt] = (dropBack[pt] || 0) + 1;
                });
                if (ed.merged) {
                    merged++;
                }
                if (ed.swapped) {
                    swapped++;
                }
            }
            (r.line_patterns || []).forEach(function(pt) {
                kept[pt] = (kept[pt] || 0) + 1;
            });
        });
        var rules = [];
        Object.keys(drop).forEach(function(pt) {
            var against = (kept[pt] || 0) + (dropBack[pt] || 0);
            if (passes(drop[pt], against)) {
                rules.push({ rule: "drop", pattern: pt, times: drop[pt], against });
            }
        });
        if (passes(merged, 0)) {
            rules.push({ rule: "merge", times: merged, against: 0 });
        }
        if (passes(swapped, 0)) {
            rules.push({ rule: "swap", times: swapped, against: 0 });
        }
        if (rules.length) {
            out.lines[vk] = rules;
        }
        if (out.fields[vk] || out.lines[vk]) {
            var newest = list.slice().sort(function(a, b) {
                return String(b.processed_at || "") < String(a.processed_at || "") ? -1 : 1;
            })[0];
            out.names[vk] = String(rowReadVendor(newest) || vk);
        }
    });
    return out;
}
function linesReconcile(ex) {
    var lines = ex && ex.line_items || [];
    if (!lines.some(function(l) {
        return parseMoney(l && l.amount) !== null;
    })) {
        return false;
    }
    if (parseMoney(ex.subtotal) === null && parseMoney(ex.total) === null) {
        return false;
    }
    return invoiceTotalsFindings(ex).length === 0;
}
function applyLearnedFixes(ex, learned) {
    var x = flattenAddresses(JSON.parse(JSON.stringify(ex || {})));
    x.bill_to = billToName(x.bill_to, x.bill_to_address_street);
    var applied = [];
    if (!learned || typeof learned !== "object") {
        return { ex: x, applied };
    }
    var vk = looseVendorKey(x.vendor_name);
    if (!vk) {
        return { ex: x, applied };
    }
    var fields = learned.fields && learned.fields[vk] || {};
    LEARNED_FIELDS.forEach(function(k) {
        var byFrom = fields[INVOICE_FIELDS[k]];
        var from = learnNorm(x[k]);
        if (!byFrom || !from || !byFrom[from]) {
            return;
        }
        var fix = byFrom[from];
        if (learnNorm(fix.to) === from) {
            return;
        }
        applied.push({ field: k, was: x[k], now: fix.to, times: fix.times, against: fix.against });
        x[k] = fix.to;
    });
    var rules = learned.lines && learned.lines[vk] || [];
    if (rules.length && Array.isArray(x.line_items) && x.line_items.length) {
        var lines = x.line_items.map(function(l) {
            var c = {};
            Object.keys(l || {}).forEach(function(k) {
                c[k] = l[k];
            });
            return c;
        });
        rules.forEach(function(r) {
            if (r.rule === "merge") {
                var joined = [], n = 0;
                lines.forEach(function(l) {
                    var prev = joined[joined.length - 1];
                    if (prev && parseMoney(l.amount) === null && parseMoney(l.quantity) === null && parseMoney(l.unit_price) === null && learnNorm(l.description)) {
                        prev.description = String(prev.description || "") + " " + String(l.description).trim();
                        n++;
                    } else {
                        joined.push(l);
                    }
                });
                if (n) {
                    lines = joined;
                    applied.push({ field: "line_items", rule: "merge", rows: n, times: r.times });
                }
            }
            if (r.rule === "swap") {
                var s = 0;
                lines.forEach(function(l) {
                    var q = parseMoney(l.quantity), u = parseMoney(l.unit_price);
                    if (q !== null && u !== null && q !== Math.round(q) && u === Math.round(u)) {
                        var t = l.quantity;
                        l.quantity = l.unit_price;
                        l.unit_price = t;
                        s++;
                    }
                });
                if (s) {
                    applied.push({ field: "line_items", rule: "swap", rows: s, times: r.times });
                }
            }
        });
        var drops = rules.filter(function(r) {
            return r.rule === "drop";
        });
        if (drops.length) {
            var gone = [], times = 0, patterns = [];
            var keep = lines.filter(function(l) {
                var pt = linePattern(l.description);
                var r = drops.filter(function(d) {
                    return d.pattern === pt;
                })[0];
                if (!r) {
                    return true;
                }
                gone.push(String(l.description || "").slice(0, 80));
                times = Math.max(times, r.times);
                if (patterns.indexOf(pt) === -1) {
                    patterns.push(pt);
                }
                return false;
            });
            var trial = {};
            Object.keys(x).forEach(function(k) {
                trial[k] = x[k];
            });
            trial.line_items = keep;
            if (gone.length && keep.length && linesReconcile(trial)) {
                lines = keep;
                applied.push({ field: "line_items", rule: "drop", pattern: patterns.join("; "), rows: gone.length, removed: gone.slice(0, 5), times });
            }
        }
        x.line_items = lines;
    }
    return { ex: x, applied };
}
function learnedFixMessage(a) {
    var n = a.times + " earlier invoice" + (a.times === 1 ? "" : "s") + " from this vendor";
    if (a.field !== "line_items") {
        return "Changed " + a.field.replace(/_/g, " ") + ' from "' + String(a.was) + '" to "' + String(a.now) + '", as reviewers did on ' + n;
    }
    if (a.rule === "drop") {
        return "Left out " + a.rows + " row" + (a.rows === 1 ? "" : "s") + ' that are not billed lines ("' + (a.removed || []).join('", "') + '"), as reviewers did on ' + n + "; the lines then add up to the printed totals";
    }
    if (a.rule === "merge") {
        return "Joined " + a.rows + " row" + (a.rows === 1 ? "" : "s") + " with no amount to the line above, as reviewers did on " + n;
    }
    return "Swapped quantity and unit price on " + a.rows + " line" + (a.rows === 1 ? "" : "s") + ", as reviewers did on " + n;
}
var WORKED_EXAMPLE_MAX_CHARS = 6e3;
function wordsOnly(text) {
    return " " + String(text || "").replace(/<\?\d+>/g, " ").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim() + " ";
}
function nameWords(name) {
    return wordsOnly(name).replace(new RegExp(" (inc|incorporated|ltd|limited|llc|plc|corp|corporation|co|gmbh|sa|bv|pty) ", "g"), " ").replace(/\s+/g, " ").trim();
}
function workedExampleFor(rows, ocrText, ownNames) {
    var text = wordsOnly(ocrText);
    if (text.length < 3) {
        return null;
    }
    var own = (ownNames || DEFAULT_OWN_COMPANY_NAMES).map(nameWords);
    var best = null;
    (rows || []).forEach(function(r) {
        if (!r || !r.lines_review || r.review_state !== "approved" || !r.drive_item_id) {
            return;
        }
        var names = [rowReadVendor(r)];
        var fv = r.party && r.party.Inv_Vendor_Name;
        if (fv && fv.v) {
            names.push(fv.v);
        }
        names.forEach(function(nm) {
            var w = nameWords(nm);
            if (w.length < 4 || own.indexOf(w) !== -1) {
                return;
            }
            if (text.indexOf(" " + w + " ") === -1) {
                return;
            }
            var at = String(r.processed_at || "");
            if (!best || w.length > best.len || w.length === best.len && at > best.at) {
                best = { len: w.length, at, row: r, vendor: String(fv && fv.v || nm) };
            }
        });
    });
    if (!best) {
        return null;
    }
    return {
        drive_item_id: best.row.drive_item_id,
        vendor: best.vendor,
        file_name: best.row.file_name || null,
        lines: best.row.lines_review.now
    };
}
function workedExampleText(example, evidence) {
    if (!example || !Array.isArray(example.lines) || !example.lines.length) {
        return "";
    }
    var page = "";
    var tables = evidence && Array.isArray(evidence.tables) ? evidence.tables : [];
    if (tables.length) {
        page = tables.map(function(t) {
            return "Table on page " + (t.page || 1) + ":\n" + (t.rows || []).map(function(row) {
                return (row || []).map(function(c) {
                    return String(c === null || c === void 0 ? "" : c).replace(/\s+/g, " ").trim();
                }).join(" | ");
            }).join("\n");
        }).join("\n\n");
    } else if (evidence && Array.isArray(evidence.pages)) {
        page = transcriptFromWords(evidence).replace(/<\?\d+>/g, "").split("\n").slice(4).join("\n");
    }
    var name = String(promptSafeName(example.vendor)).replace(/[.\s]+$/, "");
    var lines = example.lines.slice(0, 40).map(function(c) {
        var l = lineFromCompact(c);
        return JSON.stringify({ description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount });
    }).join("\n");
    var head = "WORKED EXAMPLE: AN EARLIER INVOICE FROM " + name + ", WITH ITS LINE ITEMS AS A REVIEWER CORRECTED THEM.\nUse it only if this invoice is from " + name + ". It shows how this vendor's layout maps to line items: which printed rows are billed lines and which are not, how a description that wraps onto a second row is joined, and which columns hold the quantity, unit price and amount. Its values belong to that earlier invoice: never copy a description or a figure from it.\n";
    var linesBlock = "--- EXAMPLE LINE ITEMS, AS CORRECTED ---\n" + lines + "\n--- END WORKED EXAMPLE ---\n";
    var room = WORKED_EXAMPLE_MAX_CHARS - head.length - linesBlock.length - 60;
    if (room < 200) {
        return "";
    }
    page = page.trim();
    if (page.length > room) {
        page = page.slice(0, room) + "\n[cut]";
    }
    return head + (page ? "--- EXAMPLE AS PRINTED ---\n" + page + "\n" : "") + linesBlock;
}
function linesFromExample(ex, exampleLines, transcript) {
    var lines = ex && ex.line_items || [];
    if (!Array.isArray(exampleLines) || !exampleLines.length || !lines.length) {
        return [];
    }
    var tokens = tokenise(transcript);
    var theirs = {};
    exampleLines.forEach(function(c) {
        var l = lineFromCompact(c), a = parseMoney(l.amount);
        if (a !== null && a !== 0) {
            theirs[learnNorm(l.description) + "|" + a] = 1;
        }
    });
    return lines.filter(function(l) {
        var a = parseMoney(l && l.amount);
        if (a === null || a === 0 || !theirs[learnNorm(l && l.description) + "|" + a]) {
            return false;
        }
        return invoiceFieldConfidence(tokens, Math.abs(a)) === null;
    }).map(function(l) {
        return String(l.description || "").slice(0, 80);
    });
}
function evidenceRecord(evidence, tables, layerText, ocrText) {
    var out = evidence && typeof evidence === "object" ? pageWords(evidence) : { v: 1, pages: [] };
    out.v = 2;
    out.tables = (Array.isArray(tables) ? tables : []).map(function(t) {
        return { page: t && t.pageNumber || 1, rows: (t && t.rows || []).map(function(r) {
            return (r && r.cells || []).map(function(c) {
                return c && c.text !== void 0 && c.text !== null ? String(c.text) : "";
            });
        }) };
    });
    out.text_layer = layerText ? String(layerText) : "";
    out.ocr_text = ocrText ? String(ocrText) : "";
    return out;
}
function invoiceRegressionCase(row) {
    if (!row || row.review_state !== "approved" && row.review_state !== "rejected") {
        return null;
    }
    var s = row.summary_json, f = row.fields_json;
    if (typeof s === "string") {
        try {
            s = JSON.parse(s);
        } catch (e) {
            s = null;
        }
    }
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e) {
            f = null;
        }
    }
    if (!s || !f || typeof f !== "object") {
        return null;
    }
    var lines = Array.isArray(f.line_items) ? f.line_items : [];
    var linesByHand = !!(f[LINES_REVIEW_FIELD] && f[LINES_REVIEW_FIELD].by === "human");
    if (!linesByHand && (s.line_count || 0) > lines.length) {
        return null;
    }
    var ex = {
        document_kind: s.document_kind || "invoice",
        vendor_country: s.vendor_country || null,
        bill_to_country: s.bill_to_country || null,
        paid_invoice_numbers: s.paid_invoice_numbers || [],
        line_items: lines.map(function(l) {
            return { description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount };
        })
    };
    var confidence = {};
    Object.keys(INVOICE_FIELDS).forEach(function(k) {
        var e = f[INVOICE_FIELDS[k]];
        if (!e || typeof e !== "object") {
            return;
        }
        ex[k] = e.v;
        confidence[k] = e.by === "human" || e.ok === "human" ? 1 : typeof e.c === "number" ? e.c : null;
    });
    if (s.currency && /^[A-Z]{3}$/.test(s.currency)) {
        ex.currency = s.currency;
    }
    return {
        id: row.drive_item_id || row.file_name,
        file_name: row.file_name || null,
        vendor: s.vendor_name || null,
        decision: row.review_state,
        corrected: humanCorrections(f).map(function(x) {
            return x.field;
        }).concat(linesByHand ? ["line_items"] : []),
        ex,
        confidence
    };
}
function reviseAfterReview(summaryJson, fieldsJson) {
    var s = summaryJson, f = fieldsJson;
    if (typeof s === "string") {
        try {
            s = JSON.parse(s);
        } catch (e) {
            s = null;
        }
    }
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e) {
            f = null;
        }
    }
    if (!f || typeof f !== "object" || Array.isArray(f)) {
        return null;
    }
    s = s && typeof s === "object" ? s : {};
    var ex = {
        document_kind: s.document_kind || "invoice",
        vendor_country: s.vendor_country || null,
        bill_to_country: s.bill_to_country || null,
        paid_invoice_numbers: s.paid_invoice_numbers || [],
        line_items: (Array.isArray(f.line_items) ? f.line_items : []).map(function(l) {
            return { description: l.description, quantity: l.quantity, unit_price: l.unit_price, amount: l.amount };
        })
    };
    var confidence = {};
    Object.keys(INVOICE_FIELDS).forEach(function(k) {
        var e = f[INVOICE_FIELDS[k]];
        if (!e || typeof e !== "object") {
            return;
        }
        ex[k] = e.v;
        confidence[k] = e.by === "human" || e.ok === "human" ? 1 : typeof e.c === "number" ? e.c : null;
    });
    var v = validateInvoice(ex, confidence, DEFAULT_FLOOR, {});
    var summary = {};
    Object.keys(s).forEach(function(k) {
        summary[k] = s[k];
    });
    summary.vendor_name = ex.vendor_name || null;
    summary.invoice_number = ex.invoice_number || null;
    summary.invoice_date = v.invoice_date_iso;
    summary.due_date = v.due_date_iso;
    summary.currency = v.currency;
    summary.total = parseMoney(ex.total);
    summary.balance_due = parseMoney(ex.balance_due);
    summary.payable = v.payable;
    summary.invoice_key = v.invoice_key;
    summary.bank_ref = invoiceBankRef(ex);
    summary.paid_invoice_keys = (ex.paid_invoice_numbers || []).map(function(n) {
        return invoiceKey(ex.vendor_name, n);
    }).filter(Boolean);
    summary.date_order = v.date_order;
    if (ex.line_items.length > (s.line_count || 0)) {
        summary.line_count = ex.line_items.length;
    }
    var fields = {};
    Object.keys(f).forEach(function(k) {
        fields[k] = f[k];
    });
    [["invoice_date", v.invoice_date_iso], ["due_date", v.due_date_iso]].forEach(function(d) {
        var e = fields[INVOICE_FIELDS[d[0]]];
        if (!e || typeof e !== "object") {
            return;
        }
        var copy = {};
        Object.keys(e).forEach(function(x) {
            copy[x] = e[x];
        });
        delete copy.iso;
        delete copy.assumed;
        if (d[1]) {
            copy.iso = d[1];
        }
        if (d[1] && v.date_order && v.date_order.indexOf("assumed") === 0) {
            copy.assumed = true;
        }
        fields[INVOICE_FIELDS[d[0]]] = copy;
    });
    var changed = ["vendor_name", "invoice_number", "invoice_date", "due_date", "currency", "total", "balance_due", "invoice_key", "bank_ref", "payable"].filter(function(k) {
        return JSON.stringify(s[k] === void 0 ? null : s[k]) !== JSON.stringify(summary[k] === void 0 ? null : summary[k]);
    });
    return {
        summary,
        fields,
        changed,
        recheck: { errors: v.errors, warnings: v.warnings, checks: v.checks }
    };
}
function runInvoiceRegression(c, envRows) {
    var v = validateInvoice(c.ex, c.confidence, readFloor(envRows).floor, {
        autoApproveLimits: readApprovalLimits(envRows),
        ownCompanyNames: readListSetting(envRows, "own_company_names", DEFAULT_OWN_COMPANY_NAMES)
    });
    var codes = {};
    v.errors.forEach(function(e) {
        if (e.code) {
            codes[e.code] = true;
        }
    });
    return { route: v.route, codes: Object.keys(codes).sort() };
}
function invoiceRegressionSet(rows, envRows) {
    var newest = {};
    (rows || []).forEach(function(r) {
        var c = invoiceRegressionCase(r);
        if (!c) {
            return;
        }
        var at = Date.parse(r.processed_at) || 0;
        if (!newest[c.id] || at >= newest[c.id].at) {
            newest[c.id] = { at, c };
        }
    });
    return Object.keys(newest).sort().map(function(k) {
        var c = newest[k].c;
        c.expected = runInvoiceRegression(c, envRows);
        return c;
    });
}
function checkInvoiceRegressions(cases, envRows) {
    var out = [];
    (cases || []).forEach(function(c) {
        var got = runInvoiceRegression(c, envRows);
        var want = c.expected || {};
        if (got.route !== want.route || got.codes.join() !== (want.codes || []).join()) {
            out.push({ id: c.id, file_name: c.file_name, decision: c.decision, corrected: c.corrected, expected: want, actual: got });
        }
    });
    return out;
}
function evidenceWords(evidence) {
    var out = [];
    (evidence && evidence.pages || []).forEach(function(p) {
        (p.blocks || []).forEach(function(b) {
            (b.lines || []).forEach(function(l) {
                (l.words || []).forEach(function(w) {
                    if (!w || !w.text || !w.box || typeof w.box.left !== "number") {
                        return;
                    }
                    out.push({ t: String(w.text), n: normaliseWord(w.text), page: p.number || 1, box: w.box });
                });
            });
        });
    });
    return out;
}
function round4(n) {
    return Math.round(n * 1e4) / 1e4;
}
function unionBox(run) {
    var l = 1, t = 1, r = 0, b = 0;
    run.forEach(function(w) {
        l = Math.min(l, w.box.left);
        t = Math.min(t, w.box.top);
        r = Math.max(r, w.box.left + w.box.width);
        b = Math.max(b, w.box.top + w.box.height);
    });
    return { page: run[0].page, left: round4(l), top: round4(t), width: round4(r - l), height: round4(b - t) };
}
function locateField(words, value, field, accept) {
    if (value === null || value === void 0 || value === "") {
        return null;
    }
    var ok = function(bx) {
        return !accept || accept(bx);
    };
    if (field === "tax_rate") {
        var rate = parseFloat(String(value).replace(/%/g, ""));
        if (isFinite(rate)) {
            for (var q = 0; q < words.length; q++) {
                var m = /^[(\[]?(\d+(?:\.\d+)?)(%?)[)\],;:]*$/.exec(words[q].t || "");
                if (!m || parseFloat(m[1]) !== rate) {
                    continue;
                }
                if (m[2]) {
                    return unionBox([words[q]]);
                }
                var nx = words[q + 1];
                if (nx && nx.page === words[q].page && /^%/.test(nx.t || "")) {
                    return unionBox([words[q], nx]);
                }
            }
        }
        return null;
    }
    var targets;
    if (typeof value === "number" && isFinite(value)) {
        var fixed = Math.abs(value).toFixed(2), grouped = fixed.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        targets = [grouped, fixed, String(Math.abs(value)), grouped.replace(/\.00$/, "")].filter(function(t) {
            return normaliseWord(t).length >= 3;
        });
    } else {
        targets = [String(value)];
    }
    for (var k = 0; k < targets.length; k++) {
        var target = normaliseWord(targets[k]);
        if (!target) {
            continue;
        }
        for (var i = 0; i < words.length; i++) {
            var w = words[i];
            if (!w.n) {
                continue;
            }
            if (w.n.length > target.length && w.n.slice(-target.length) === target && /[:#]/.test(w.t) && ok(unionBox([w]))) {
                return unionBox([w]);
            }
            if (target.indexOf(w.n) !== 0) {
                continue;
            }
            var acc = "", run = [];
            for (var j = i; j < words.length && words[j].page === w.page; j++) {
                if (!words[j].n) {
                    run.push(words[j]);
                    continue;
                }
                acc += words[j].n;
                run.push(words[j]);
                if (acc === target) {
                    if (ok(unionBox(run))) {
                        return unionBox(run);
                    }
                    break;
                }
                if (target.indexOf(acc) !== 0) {
                    break;
                }
            }
        }
    }
    if (field === "invoice_date" || field === "due_date") {
        var want = {};
        [true, false].forEach(function(df) {
            var p = parseInvoiceDate(value, df);
            if (p) {
                want[p.iso] = true;
            }
        });
        var datey = function(t) {
            return /^[(\[]?\d{1,4}(st|nd|rd|th)?[\-\/.,:;)\]]*(\d{1,4}[\-\/.,]*)*$/i.test(t) || /^[\-\/.,]+$/.test(t) || MONTHS.indexOf(t.toLowerCase().replace(/[^a-z]/g, "").slice(0, 3)) !== -1 || /^(mon|tue|wed|thu|fri|sat|sun)/i.test(t);
        };
        var best = null;
        for (var a = 0; a < words.length; a++) {
            for (var n = 1; n <= 7 && a + n <= words.length; n++) {
                var seg = words.slice(a, a + n);
                if (seg[seg.length - 1].page !== seg[0].page || !datey(seg[seg.length - 1].t)) {
                    break;
                }
                var str = seg.map(function(x) {
                    return x.t;
                }).join(" ").replace(/^[(\[]+|[,;:.)\]\-\/\s]+$/g, "");
                var hit = [true, false].some(function(df) {
                    var p = parseInvoiceDate(str, df);
                    return p && want[p.iso] && !p.monthOnly;
                });
                if (hit) {
                    if (!best || n < best.length) {
                        best = seg;
                    }
                    break;
                }
            }
        }
        if (best) {
            return unionBox(best);
        }
    }
    return null;
}
function pageWords(evidence) {
    var pages = [];
    (evidence && evidence.pages || []).forEach(function(p) {
        var w = [];
        (p.blocks || []).forEach(function(b) {
            (b.lines || []).forEach(function(l) {
                (l.words || []).forEach(function(x) {
                    if (!x || !x.text || !x.box || typeof x.box.left !== "number") {
                        return;
                    }
                    w.push([
                        String(x.text),
                        round4(x.box.left),
                        round4(x.box.top),
                        round4(x.box.width),
                        round4(x.box.height),
                        typeof x.confidence === "number" ? Math.round(x.confidence * 100) / 100 : null
                    ]);
                });
            });
        });
        pages.push({ n: p.number || pages.length + 1, w });
    });
    return { v: 1, pages };
}
function addressPartAccept(k, out) {
    var m = /^Inv_(.+)_Address_(City|Region|Postal_Code|Country)$/.exec(k);
    if (!m) {
        return null;
    }
    var street = out["Inv_" + m[1] + "_Address_Street"];
    var name = m[1] === "Bill_To" ? out.Inv_Bill_To : null;
    var a = street && street.b || name && name.b || null;
    if (!a) {
        return null;
    }
    return function(bx) {
        return bx.page === a.page && bx.top >= a.top - 5e-3 && bx.top <= a.top + 0.12 && bx.left >= a.left - 0.05 && bx.left <= a.left + 0.45;
    };
}
function invoiceFieldBoxes(fields, evidence) {
    var words = evidenceWords(evidence);
    var out = {};
    var first = function(k) {
        return /_Address_Street$/.test(k) || k === "Inv_Bill_To" ? 0 : 1;
    };
    Object.keys(fields || {}).sort(function(a, b) {
        return first(a) - first(b);
    }).forEach(function(k) {
        var f = fields[k];
        if (!f || typeof f !== "object" || Array.isArray(f) || !("v" in f) || !words.length || f.bb === "human") {
            out[k] = f;
            return;
        }
        var byName = null;
        Object.keys(INVOICE_FIELDS).forEach(function(n) {
            if (INVOICE_FIELDS[n] === k) {
                byName = n;
            }
        });
        var accept = addressPartAccept(k, out);
        var box = locateField(words, f.by === "human" && f.was !== void 0 && f.was !== null ? f.was : f.v, byName, accept);
        var copy = {};
        Object.keys(f).forEach(function(x) {
            copy[x] = f[x];
        });
        if (box) {
            copy.b = box;
        } else if (accept) {
            delete copy.b;
        }
        out[k] = copy;
    });
    var ordered = {};
    Object.keys(fields || {}).forEach(function(k) {
        ordered[k] = out[k];
    });
    return ordered;
}
function backfillFieldBoxes(fieldsJson, evidence) {
    var fields = null;
    try {
        fields = typeof fieldsJson === "string" ? JSON.parse(fieldsJson) : fieldsJson;
    } catch (e) {
        fields = null;
    }
    if (!fields || typeof fields !== "object" || Array.isArray(fields) || !evidence || typeof evidence !== "object") {
        return { fields_json: typeof fieldsJson === "string" ? fieldsJson : JSON.stringify(fieldsJson || {}), words_json: "", boxed: 0 };
    }
    var withBoxes = invoiceFieldBoxes(fields, evidence), boxed = 0;
    Object.keys(withBoxes).forEach(function(k) {
        var f = withBoxes[k];
        if (f && f.b && !(fields[k] && fields[k].b)) {
            boxed++;
        }
    });
    return { fields_json: JSON.stringify(withBoxes), words_json: JSON.stringify(pageWords(evidence)), boxed };
}
function rowsNeedingBoxes(rows) {
    var newest = {};
    (rows || []).forEach(function(r) {
        var p = r && r.properties || {};
        var d = p["9WE8YL-EPJAO3"];
        if (!d) {
            return;
        }
        var at = String(p["W2WWD3-ZPLB2B"] || "");
        if (!newest[d] || at > newest[d].at || at === newest[d].at && Number(r.id) > Number(newest[d].r.id)) {
            newest[d] = { at, r };
        }
    });
    var out = [];
    Object.keys(newest).forEach(function(d) {
        var r = newest[d].r, p = r.properties, f = null;
        try {
            f = JSON.parse(p["KA4QOA-PX5KWB"]);
        } catch (e) {
            f = null;
        }
        if (!f || typeof f !== "object") {
            return;
        }
        var keys = Object.keys(f).filter(function(k) {
            return f[k] && typeof f[k] === "object" && !Array.isArray(f[k]) && "v" in f[k];
        });
        if (!keys.length || keys.some(function(k) {
            return f[k].b;
        })) {
            return;
        }
        out.push({ row_id: String(r.id), drive_item_id: d, file_name: p["WWO2NY-WRVEGO"] || null, fields_json: p["KA4QOA-PX5KWB"] });
    });
    out.sort(function(a, b) {
        return Number(a.row_id) - Number(b.row_id);
    });
    return out;
}
var CELL_MAX_CHARS = 3900;
function fitFieldsToCell(fields, max) {
    var cap = typeof max === "number" ? max : CELL_MAX_CHARS;
    var f = fields;
    if (typeof f === "string") {
        try {
            f = JSON.parse(f);
        } catch (e) {
            return { fields, dropped: [] };
        }
    }
    if (!f || typeof f !== "object" || Array.isArray(f)) {
        return { fields, dropped: [] };
    }
    var out = JSON.parse(JSON.stringify(f));
    var dropped = [];
    var size = function() {
        return JSON.stringify(out).length;
    };
    if (size() <= cap) {
        return { fields: out, dropped };
    }
    var keys = function(re) {
        return Object.keys(out).filter(function(k) {
            return re.test(k);
        });
    };
    var unbox = function(k) {
        if (out[k] && out[k].b && out[k].bb !== "human") {
            delete out[k].b;
            return true;
        }
        return false;
    };
    var steps = [
        ["reviewer-replaced lines", function() {
            if (out.line_items_was !== void 0) {
                delete out.line_items_was;
                return true;
            }
            return false;
        }],
        ["old bill-to block", function() {
            var e = out.Inv_Bill_To;
            if (e && e.was_block !== void 0) {
                delete e.was_block;
                return true;
            }
            return false;
        }],
        ["ship-to address boxes", function() {
            return keys(/^Inv_Ship_To_Address_/).map(unbox).some(Boolean);
        }],
        ["bill-to address boxes", function() {
            return keys(/^Inv_Bill_To_Address_/).map(unbox).some(Boolean);
        }],
        ["remit-to address boxes", function() {
            return keys(/^Inv_Remit_To_Address_/).map(unbox).some(Boolean);
        }],
        ["vendor address boxes", function() {
            return keys(/^Inv_Vendor_Address_/).map(unbox).some(Boolean);
        }],
        ["ship-to address", function() {
            var k = keys(/^Inv_Ship_To_Address_/);
            k.forEach(function(x) {
                delete out[x];
            });
            return k.length > 0;
        }],
        ["long line descriptions", function() {
            var cut = false;
            (out.line_items || []).forEach(function(l) {
                if (l && l.description && l.description.length > 60) {
                    l.description = l.description.slice(0, 57) + "...";
                    cut = true;
                }
            });
            return cut;
        }],
        ["boxes on fields that do not decide the payment", function() {
            var keep = {
                Inv_Vendor_Name: 1,
                Inv_Invoice_Number: 1,
                Inv_Invoice_Date: 1,
                Inv_Due_Date: 1,
                Inv_Total: 1,
                Inv_Currency: 1,
                Inv_Bank_Account_Number: 1,
                Inv_Bank_IBAN: 1,
                Inv_Bank_Sort_Code: 1,
                Inv_Bank_Routing_Number: 1,
                Inv_Bank_SWIFT: 1
            };
            return Object.keys(out).filter(function(k) {
                return !keep[k];
            }).map(unbox).some(Boolean);
        }]
    ];
    out._fit = { dropped };
    for (var i = 0; i < steps.length && size() > cap; i++) {
        if (steps[i][1]()) {
            dropped.push(steps[i][0]);
        }
    }
    var lines = Array.isArray(out.line_items) ? out.line_items : [];
    var total = lines.length;
    if (size() > cap && lines.length) {
        dropped.push("lines after the first " + lines.length + " of " + total);
    }
    while (size() > cap && lines.length > 0) {
        lines.pop();
        dropped[dropped.length - 1] = "lines after the first " + lines.length + " of " + total;
    }
    if (!dropped.length) {
        delete out._fit;
    }
    if (size() > cap) {
        out._fit = { dropped, over: true };
    }
    return { fields: out, dropped };
}
function transcriptFromWords(words) {
    var pages = words && words.pages || [];
    var out = [
        "DOCUMENT TRANSCRIPT",
        "OCR confidence (0-100) is marked inline after every word as word<?nn>. These markers are the ONLY evidence you have about legibility.",
        "The document has " + pages.length + " page" + (pages.length === 1 ? "" : "s") + ", marked below.",
        ""
    ];
    pages.forEach(function(p) {
        out.push("===== PAGE " + (p.n || 1) + " =====");
        var line = [], lastTop = null, lastH = 0;
        (p.w || []).forEach(function(w) {
            var text = String(w[0] || ""), top = Number(w[2]) || 0, h = Number(w[4]) || 0, c = w[5];
            if (!text) {
                return;
            }
            if (lastTop !== null && Math.abs(top - lastTop) > Math.max(lastH, h) * 0.6) {
                out.push(line.join(" "));
                line = [];
            }
            line.push(typeof c === "number" ? text + "<?" + Math.round(c * 100) + ">" : text);
            lastTop = top;
            lastH = h;
        });
        if (line.length) {
            out.push(line.join(" "));
        }
    });
    return out.join("\n") + "\n";
}
function evidenceFromWords(words) {
    return {
        pages: (words && words.pages || []).map(function(p) {
            return { number: p.n || 1, blocks: [{ kind: "text", lines: [{ words: (p.w || []).map(function(w) {
                return {
                    text: String(w[0] || ""),
                    confidence: typeof w[5] === "number" ? w[5] : null,
                    box: { left: Number(w[1]), top: Number(w[2]), width: Number(w[3]), height: Number(w[4]) }
                };
            }) }] }] };
        })
    };
}
function refreshFromReread(oldFields, newFields) {
    var o = oldFields, n = newFields;
    if (typeof o === "string") {
        try {
            o = JSON.parse(o);
        } catch (e) {
            o = null;
        }
    }
    if (typeof n === "string") {
        try {
            n = JSON.parse(n);
        } catch (e) {
            n = null;
        }
    }
    if (!o || typeof o !== "object" || Array.isArray(o) || !n || typeof n !== "object") {
        return null;
    }
    var out = {}, added = [];
    Object.keys(o).forEach(function(k) {
        out[k] = o[k];
    });
    var touched = function(e) {
        return e && (e.by === "human" || e.ok === "human" || e.bb === "human");
    };
    Object.keys(INVOICE_FIELDS).forEach(function(name) {
        var k = INVOICE_FIELDS[name], was = o[k], now = n[k];
        if (!now || typeof now !== "object" || !("v" in now)) {
            return;
        }
        if (was === void 0) {
            out[k] = now;
            added.push(k);
            return;
        }
        if (!was || typeof was !== "object" || touched(was)) {
            return;
        }
        if ((name === "invoice_date" || name === "due_date") && !was.iso && now.iso && normaliseWord(was.v) === normaliseWord(now.v)) {
            var d = {};
            Object.keys(was).forEach(function(x) {
                d[x] = was[x];
            });
            d.iso = now.iso;
            if (now.assumed) {
                d.assumed = true;
            }
            out[k] = d;
            added.push(k + ".iso");
        }
        if (name === "bill_to") {
            var trimmed = billToName(was.v, n.Inv_Bill_To_Address_Street && n.Inv_Bill_To_Address_Street.v);
            if (trimmed !== was.v) {
                var b = {};
                Object.keys(was).forEach(function(x) {
                    b[x] = was[x];
                });
                b.v = trimmed;
                b.was_block = was.v;
                if (now.b && normaliseWord(now.v) === normaliseWord(trimmed)) {
                    b.b = now.b;
                }
                out[k] = b;
                added.push(k);
            }
        }
    });
    out._reread = { at: (/* @__PURE__ */ new Date()).toISOString(), added: added.length };
    return { fields: out, added };
}
function rowsNeedingReread(rows) {
    var newest = {};
    (rows || []).forEach(function(r) {
        var p = r && r.properties || {};
        var d = p["9WE8YL-EPJAO3"];
        if (!d) {
            return;
        }
        var at = String(p["W2WWD3-ZPLB2B"] || "");
        if (!newest[d] || at > newest[d].at || at === newest[d].at && Number(r.id) > Number(newest[d].r.id)) {
            newest[d] = { at, r };
        }
    });
    var out = [];
    Object.keys(newest).forEach(function(d) {
        var r = newest[d].r, p = r.properties, f = null;
        try {
            f = JSON.parse(p["KA4QOA-PX5KWB"]);
        } catch (e) {
            f = null;
        }
        if (!f || typeof f !== "object" || f._reread) {
            return;
        }
        if (Object.keys(f).some(function(k) {
            return /_Address_/.test(k);
        })) {
            return;
        }
        out.push({ row_id: String(r.id), drive_item_id: d, file_name: p["WWO2NY-WRVEGO"] || null });
    });
    out.sort(function(a, b) {
        return Number(a.row_id) - Number(b.row_id);
    });
    return out;
}
var ROLE_RANK = { reviewer: 1, approver: 2, admin: 3 };
var PAYMENT_FIELDS = [
    "Inv_Vendor_Name",
    "Inv_Invoice_Number",
    "Inv_Currency",
    "Inv_Subtotal",
    "Inv_Tax_Amount",
    "Inv_Total",
    "Inv_Balance_Due",
    "Inv_Amount_Paid",
    "Inv_Discount",
    "Inv_Shipping",
    "Inv_Bank_Name",
    "Inv_Bank_Account_Number",
    "Inv_Bank_IBAN",
    "Inv_Bank_Sort_Code",
    "Inv_Bank_Routing_Number",
    "Inv_Bank_SWIFT",
    "Inv_Remit_To_Address_Street",
    "Inv_Remit_To_Address_City",
    "Inv_Remit_To_Address_Region",
    "Inv_Remit_To_Address_Postal_Code",
    "Inv_Remit_To_Address_Country"
];
var BANK_HOLDS = ["BANK_DETAILS_CHANGED", "NEW_BANK_DETAILS"];
var AMOUNT_HOLDS = ["OVER_APPROVAL_LIMIT", "NO_APPROVAL_LIMIT"];
var OVERRIDE_REASON_MIN = 10;
function readApprovalPolicy(raw) {
    var p = raw;
    if (typeof raw === "string") {
        try {
            p = JSON.parse(raw);
        } catch (e) {
            p = null;
        }
    }
    var out = { configured: false, roles: {}, anyReviewer: false, twoAbove: 10 };
    if (!p || typeof p !== "object" || Array.isArray(p)) {
        return out;
    }
    function add(list, role) {
        (Array.isArray(list) ? list : []).forEach(function(id) {
            var k = String(id === null || id === void 0 ? "" : id).trim();
            if (k && (!out.roles[k] || ROLE_RANK[role] > ROLE_RANK[out.roles[k]])) {
                out.roles[k] = role;
            }
        });
    }
    add(p.reviewers, "reviewer");
    add(p.approvers, "approver");
    add(p.admins, "admin");
    out.anyReviewer = p.reviewers === "*";
    var m = Number(p.two_approvers_above);
    if (p.two_approvers_above !== void 0 && p.two_approvers_above !== null && isFinite(m) && m >= 1) {
        out.twoAbove = m;
    }
    out.configured = Object.keys(out.roles).some(function(k) {
        return out.roles[k] === "admin";
    });
    return out;
}
var ON_FILE_HOLDS = [
    "DUPLICATE_INVOICE",
    "POSSIBLE_DUPLICATE",
    "ALREADY_PAID",
    "PARTLY_PAID",
    "CREDIT_NOTE_ON_FILE",
    "BANK_DETAILS_CHANGED",
    "NEW_BANK_DETAILS",
    "OVER_APPROVAL_LIMIT",
    "NO_APPROVAL_LIMIT"
];
function gateFindings(validation, fields) {
    var v = validation && typeof validation === "object" ? validation : {};
    function codes(list) {
        return (Array.isArray(list) ? list : []).map(function(e) {
            return e && e.code ? String(e.code) : "";
        }).filter(Boolean);
    }
    var read = codes(v.errors);
    var out = v.after_review && Array.isArray(v.after_review.errors) ? codes(v.after_review.errors).concat(read.filter(function(c) {
        return ON_FILE_HOLDS.indexOf(c) !== -1;
    })) : read;
    var f = fields && typeof fields === "object" ? fields : {};
    var bankByHand = Object.keys(f).some(function(k) {
        return /^Inv_Bank_/.test(k) && f[k] && f[k].by === "human";
    });
    if (bankByHand && out.indexOf("NEW_BANK_DETAILS") === -1) {
        out.push("BANK_DETAILS_CHANGED");
    }
    var seen = {};
    return out.filter(function(c) {
        if (seen[c]) {
            return false;
        }
        seen[c] = true;
        return true;
    });
}
function roleOf(policy, user) {
    var u = String(user === null || user === void 0 ? "" : user).trim();
    if (!u || u === "unknown" || u === "unidentified session" || !policy) {
        return null;
    }
    return policy.roles[u] || (policy.anyReviewer ? "reviewer" : null);
}
function touchedPayment(entry) {
    if (!entry || typeof entry !== "object") {
        return false;
    }
    if (entry.lines_corrected === true) {
        return true;
    }
    return (Array.isArray(entry.corrected) ? entry.corrected : []).some(function(k) {
        return PAYMENT_FIELDS.indexOf(String(k)) !== -1;
    });
}
function standingApprovals(history) {
    var list = [];
    (Array.isArray(history) ? history : []).forEach(function(e) {
        if (!e || typeof e !== "object") {
            return;
        }
        if (touchedPayment(e)) {
            list = [];
        }
        if (e.decision === "approve") {
            list.push({ by: String(e.by || ""), role: e.role || null, at: e.at || null });
        }
    });
    return list;
}
function approvalsNeeded(summary, limits, policy) {
    var s = summary || {};
    var cur = String(s.currency || "").toUpperCase();
    var limit = limits && typeof limits[cur] === "number" && isFinite(limits[cur]) ? limits[cur] : null;
    var amount = typeof s.total === "number" && isFinite(s.total) ? Math.abs(s.total) : null;
    if (limit === null || amount === null) {
        return {
            count: 2,
            admin: true,
            limit,
            currency: cur || null,
            amount,
            why: amount === null ? "the total is not known" : "there is no approval limit for " + (cur || "this currency")
        };
    }
    var twoAbove = policy && policy.twoAbove ? policy.twoAbove : 10;
    if (amount > limit * twoAbove) {
        return { count: 2, admin: true, limit, currency: cur, amount, why: "it is more than " + twoAbove + " times the " + cur + " limit" };
    }
    if (amount > limit) {
        return { count: 1, admin: true, limit, currency: cur, amount, why: "it is over the " + cur + " limit" };
    }
    return { count: 1, admin: false, limit, currency: cur, amount, why: "" };
}
function bankVerifiedBy(history, bankRef, notBy) {
    if (!bankRef) {
        return null;
    }
    var found = null;
    (Array.isArray(history) ? history : []).forEach(function(e) {
        if (e && e.decision === "verify_bank" && String(e.bank_ref || "") === String(bankRef) && notBy.indexOf(String(e.by || "")) === -1) {
            found = e;
        }
    });
    return found;
}
function decisionGate(a) {
    var policy = a.policy || readApprovalPolicy(null);
    var action = a.action;
    var user = String(a.user === null || a.user === void 0 ? "" : a.user);
    var history = Array.isArray(a.history) ? a.history : [];
    var findings = (Array.isArray(a.findings) ? a.findings : []).map(String);
    function no(code, message) {
        return { ok: false, code, message };
    }
    if (!policy.configured) {
        return no("NO_POLICY", "Approvals are not set up: approval_policy in the project settings names no admin.");
    }
    var role = roleOf(policy, user);
    if (!role) {
        return no("NO_ROLE", "You have no role on this invoice queue. Ask an admin to add you.");
    }
    if (action === "save") {
        return { ok: true, state: null, role };
    }
    if (action === "verify_bank") {
        var hasHold = findings.some(function(c) {
            return BANK_HOLDS.indexOf(c) !== -1;
        });
        var ref = a.summary && a.summary.bank_ref ? String(a.summary.bank_ref) : "";
        var v = a.verification || {};
        if (!hasHold || !ref) {
            return no("NO_BANK_HOLD", "There are no new or changed bank details on this invoice to verify.");
        }
        if (standingApprovals(history).some(function(x) {
            return x.by === user;
        })) {
            return no("VERIFIER_APPROVED", "You approved this invoice, so someone else must make the call-back.");
        }
        if (String(v.method || "") !== "call-back") {
            return no("BAD_VERIFICATION", "Bank details are verified by calling the vendor back.");
        }
        if (!/\d{6,}/.test(String(v.phone || "").replace(/\D/g, ""))) {
            return no("BAD_VERIFICATION", "Record the number you called: one you already held for the vendor, never one printed on the invoice.");
        }
        if (!String(v.contact || "").trim()) {
            return no("BAD_VERIFICATION", "Record who at the vendor confirmed the details.");
        }
        if (v.confirmed !== true) {
            return no("BAD_VERIFICATION", "Only record a call-back in which the vendor confirmed these details.");
        }
        return { ok: true, state: null, role, bank_ref: ref };
    }
    if (action === "reject") {
        if (ROLE_RANK[role] < ROLE_RANK.approver) {
            return no("ROLE_TOO_LOW", "Reviewers correct invoices; an approver or admin rejects them.");
        }
        return { ok: true, state: "rejected", role };
    }
    if (action !== "approve") {
        return no("BAD_ACTION", "Unknown action.");
    }
    if (ROLE_RANK[role] < ROLE_RANK.approver) {
        return no("ROLE_TOO_LOW", "Reviewers correct invoices; an approver or admin approves them. Save your corrections instead.");
    }
    var corrected = (Array.isArray(a.corrected) ? a.corrected : []).map(String);
    if (touchedPayment({ corrected, lines_corrected: a.lines_corrected === true })) {
        return no("OWN_CORRECTION", "You are changing who is paid or how much, so someone else must approve. Save your corrections instead.");
    }
    if (history.some(function(e) {
        return e && e.by === user && touchedPayment(e);
    })) {
        return no("OWN_CORRECTION", "You changed who is paid or how much on this invoice, so someone else must approve it.");
    }
    var standing = standingApprovals(history);
    if (standing.some(function(x) {
        return x.by === user;
    })) {
        return no("ALREADY_APPROVED", "You have already approved this invoice; it needs a second, different approver.");
    }
    var others = findings.filter(function(c) {
        return AMOUNT_HOLDS.indexOf(c) === -1;
    });
    if (others.length && String(a.note || "").trim().length < OVERRIDE_REASON_MIN) {
        return no("REASON_NEEDED", "Say why you are approving past " + others.join(", ") + " (a note of at least " + OVERRIDE_REASON_MIN + " characters).");
    }
    if (findings.some(function(c) {
        return BANK_HOLDS.indexOf(c) !== -1;
    })) {
        var approvers = standing.map(function(x) {
            return x.by;
        }).concat([user]);
        if (!bankVerifiedBy(history, a.summary && a.summary.bank_ref, approvers)) {
            return no("BANK_NOT_VERIFIED", "The bank details are new or changed. Someone who is not approving this invoice must call the vendor back on a number already held and record it first.");
        }
    }
    var need = approvalsNeeded(a.summary, a.limits, policy);
    var after = standing.concat([{ by: user, role }]);
    var adminIn = after.some(function(x) {
        return x.role === "admin";
    });
    if (after.length >= need.count) {
        if (need.admin && !adminIn) {
            return no("ADMIN_NEEDED", "An admin must approve this invoice: " + need.why + ".");
        }
        return { ok: true, state: "approved", role, approvals: after.length, needed: need.count };
    }
    return {
        ok: true,
        state: "awaiting_approval",
        role,
        approvals: after.length,
        needed: need.count,
        message: "Approval " + after.length + " of " + need.count + " recorded: " + need.why + (need.admin && !adminIn ? "; the next must be an admin" : "") + "."
    };
}
var SHA256_K = [
    1116352408,
    1899447441,
    3049323471,
    3921009573,
    961987163,
    1508970993,
    2453635748,
    2870763221,
    3624381080,
    310598401,
    607225278,
    1426881987,
    1925078388,
    2162078206,
    2614888103,
    3248222580,
    3835390401,
    4022224774,
    264347078,
    604807628,
    770255983,
    1249150122,
    1555081692,
    1996064986,
    2554220882,
    2821834349,
    2952996808,
    3210313671,
    3336571891,
    3584528711,
    113926993,
    338241895,
    666307205,
    773529912,
    1294757372,
    1396182291,
    1695183700,
    1986661051,
    2177026350,
    2456956037,
    2730485921,
    2820302411,
    3259730800,
    3345764771,
    3516065817,
    3600352804,
    4094571909,
    275423344,
    430227734,
    506948616,
    659060556,
    883997877,
    958139571,
    1322822218,
    1537002063,
    1747873779,
    1955562222,
    2024104815,
    2227730452,
    2361852424,
    2428436474,
    2756734187,
    3204031479,
    3329325298
];
function sha256Hex(text) {
    var s = unescape(encodeURIComponent(String(text)));
    var bytes = [];
    for (var i = 0; i < s.length; i++) {
        bytes.push(s.charCodeAt(i) & 255);
    }
    var bitLen = bytes.length * 8;
    bytes.push(128);
    while (bytes.length % 64 !== 56) {
        bytes.push(0);
    }
    var hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0;
    bytes.push(
        hi >>> 24 & 255,
        hi >>> 16 & 255,
        hi >>> 8 & 255,
        hi & 255,
        lo >>> 24 & 255,
        lo >>> 16 & 255,
        lo >>> 8 & 255,
        lo & 255
    );
    var H = [1779033703, 3144134277, 1013904242, 2773480762, 1359893119, 2600822924, 528734635, 1541459225];
    var W = new Array(64);
    function rotr(x, n) {
        return x >>> n | x << 32 - n;
    }
    for (var off = 0; off < bytes.length; off += 64) {
        var t;
        for (t = 0; t < 16; t++) {
            W[t] = bytes[off + 4 * t] << 24 | bytes[off + 4 * t + 1] << 16 | bytes[off + 4 * t + 2] << 8 | bytes[off + 4 * t + 3];
        }
        for (t = 16; t < 64; t++) {
            var s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ W[t - 15] >>> 3;
            var s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ W[t - 2] >>> 10;
            W[t] = W[t - 16] + s0 + W[t - 7] + s1 | 0;
        }
        var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
        for (t = 0; t < 64; t++) {
            var t1 = h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + (e & f ^ ~e & g) + SHA256_K[t] + W[t] | 0;
            var t2 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + (a & b ^ a & c ^ b & c) | 0;
            h = g;
            g = f;
            f = e;
            e = d + t1 | 0;
            d = c;
            c = b;
            b = a;
            a = t1 + t2 | 0;
        }
        H[0] = H[0] + a | 0;
        H[1] = H[1] + b | 0;
        H[2] = H[2] + c | 0;
        H[3] = H[3] + d | 0;
        H[4] = H[4] + e | 0;
        H[5] = H[5] + f | 0;
        H[6] = H[6] + g | 0;
        H[7] = H[7] + h | 0;
    }
    return H.map(function(x) {
        return ("00000000" + (x >>> 0).toString(16)).slice(-8);
    }).join("");
}
var POLICY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
var POLICY_MAX_CHARS = 3500;
function policyFingerprint(prevFp, row) {
    return sha256Hex([
        String(prevFp || ""),
        String(row.version),
        String(row.policy_json || ""),
        String(row.saved_by || ""),
        String(row.saved_at || ""),
        String(row.note || "")
    ].join("\n"));
}
function cleanPolicy(p) {
    if (typeof p === "string") {
        try {
            p = JSON.parse(p);
        } catch (e) {
            return { error: "The policy is not valid JSON." };
        }
    }
    if (!p || typeof p !== "object" || Array.isArray(p)) {
        return { error: "The policy must be an object." };
    }
    var bad = "";
    function ids(list, what) {
        if (list === void 0 || list === null) {
            return [];
        }
        if (!Array.isArray(list)) {
            bad = bad || what + " must be a list of user ids.";
            return [];
        }
        var out = [];
        list.forEach(function(x) {
            var id = String(x === null || x === void 0 ? "" : x).trim();
            if (!POLICY_ID_RE.test(id)) {
                bad = bad || "Not a user id in " + what + ': "' + id.slice(0, 40) + '".';
                return;
            }
            if (out.indexOf(id) === -1) {
                out.push(id);
            }
        });
        return out;
    }
    var admins = ids(p.admins, "admins");
    var approvers = ids(p.approvers, "approvers").filter(function(id) {
        return admins.indexOf(id) === -1;
    });
    var reviewers = p.reviewers === "*" ? "*" : ids(p.reviewers, "reviewers").filter(function(id) {
        return admins.indexOf(id) === -1 && approvers.indexOf(id) === -1;
    });
    var two = p.two_approvers_above === void 0 || p.two_approvers_above === null || p.two_approvers_above === "" ? 10 : Number(p.two_approvers_above);
    if (!isFinite(two) || two < 1 || two > 1e3) {
        bad = bad || "The two-approver threshold must be a number from 1 to 1000 (times the approval limit).";
    }
    var names = {};
    var listed = admins.concat(approvers, reviewers === "*" ? [] : reviewers);
    if (p.names && typeof p.names === "object" && !Array.isArray(p.names)) {
        Object.keys(p.names).sort().forEach(function(id) {
            var n = String(p.names[id] === null || p.names[id] === void 0 ? "" : p.names[id]).replace(/\s+/g, " ").trim().slice(0, 80);
            if (n && listed.indexOf(id) !== -1) {
                names[id] = n;
            }
        });
    }
    if (bad) {
        return { error: bad };
    }
    return { policy: { admins, approvers, reviewers, two_approvers_above: two, names } };
}
function policyChanges(before, after) {
    var out = [];
    function roleIn(p, id) {
        if (!p) {
            return "";
        }
        if ((p.admins || []).indexOf(id) !== -1) {
            return "admin";
        }
        if ((p.approvers || []).indexOf(id) !== -1) {
            return "approver";
        }
        if (Array.isArray(p.reviewers) && p.reviewers.indexOf(id) !== -1) {
            return "reviewer";
        }
        return "";
    }
    function who(id) {
        var n = after && after.names && after.names[id] || before && before.names && before.names[id];
        return n ? n + " (" + id + ")" : id;
    }
    var ids = [];
    [before, after].forEach(function(p) {
        if (!p) {
            return;
        }
        (p.admins || []).concat(p.approvers || [], Array.isArray(p.reviewers) ? p.reviewers : []).forEach(function(id) {
            if (ids.indexOf(id) === -1) {
                ids.push(id);
            }
        });
    });
    ids.forEach(function(id) {
        var was = roleIn(before, id), now = roleIn(after, id);
        if (was === now) {
            return;
        }
        out.push(!was ? "added " + who(id) + " as " + now : !now ? "removed " + who(id) + " (was " + was + ")" : who(id) + ": " + was + " to " + now);
    });
    var anyB = before && before.reviewers === "*", anyA = after && after.reviewers === "*";
    if (anyB !== anyA) {
        out.push(anyA ? "anyone signed in may now correct" : "only listed people may correct");
    }
    var tb = before ? before.two_approvers_above : null, ta = after ? after.two_approvers_above : null;
    if (tb !== ta && ta !== null) {
        out.push("two approvers above " + ta + " times the limit" + (tb !== null && tb !== void 0 ? " (was " + tb + ")" : ""));
    }
    return out;
}
function readPolicyVersions(rows, head, settings) {
    var glass = cleanPolicy(settings || {});
    var glassAdmins = glass.policy ? glass.policy.admins : [];
    var list = (Array.isArray(rows) ? rows : []).map(function(r) {
        return {
            version: Number(r && r.version),
            policy_json: String(r && r.policy_json || ""),
            saved_by: String(r && r.saved_by || ""),
            saved_at: String(r && r.saved_at || ""),
            prev_fp: String(r && r.prev_fp || ""),
            fp: String(r && r.fp || ""),
            note: String(r && r.note || "")
        };
    }).filter(function(r) {
        return r.version >= 1 && r.version === Math.floor(r.version);
    });
    list.sort(function(a, b) {
        return b.version - a.version;
    });
    var parsed = {};
    list.forEach(function(r) {
        var c = cleanPolicy(r.policy_json);
        parsed[r.version + ":" + r.fp] = c.policy || null;
    });
    var history = list.slice(0, 20).map(function(r, i) {
        var prev = list[i + 1];
        return {
            version: r.version,
            saved_by: r.saved_by,
            saved_at: r.saved_at,
            note: r.note,
            reset: r.prev_fp === "reset",
            changes: policyChanges(prev ? parsed[prev.version + ":" + prev.fp] : null, parsed[r.version + ":" + r.fp])
        };
    });
    var headV = head && Number(head.version) >= 1 ? Number(head.version) : 0;
    function broken(problem) {
        return {
            ok: false,
            source: "table",
            version: list.length ? list[0].version : headV,
            policy: null,
            fp: list.length ? list[0].fp : "",
            saved_by: "",
            saved_at: "",
            problem,
            history,
            settings_admins: glassAdmins
        };
    }
    if (!list.length) {
        if (headV) {
            return broken("Version " + headV + " of the approval policy was saved, but the table holds no versions: rows were deleted outside the app.");
        }
        return {
            ok: true,
            source: "settings",
            version: 0,
            policy: glass.policy && glass.policy.admins.length ? glass.policy : null,
            fp: "",
            saved_by: "",
            saved_at: "",
            problem: "",
            history: [],
            settings_admins: glassAdmins
        };
    }
    var top = list[0];
    if (list.length > 1 && list[1].version === top.version) {
        return broken("Two versions numbered " + top.version + " were saved at the same moment.");
    }
    if (!headV || headV !== top.version || String(head.fp || "") !== top.fp) {
        return broken("The newest version in the table (" + top.version + ") is not the last one saved (" + (headV || "none") + "): the table was changed outside the app.");
    }
    var byVersion = {};
    list.forEach(function(r) {
        (byVersion[r.version] = byVersion[r.version] || []).push(r);
    });
    var cur = top;
    for (; ; ) {
        if (policyFingerprint(cur.prev_fp, cur) !== cur.fp) {
            return broken("Version " + cur.version + " was changed outside the app.");
        }
        if (cur.prev_fp === "reset") {
            if (glassAdmins.indexOf(cur.saved_by) === -1) {
                return broken("Version " + cur.version + " restarted the policy but was not saved by an admin named in the project settings.");
            }
            break;
        }
        if (cur.version === 1) {
            if (cur.prev_fp !== "") {
                return broken("Version 1 names a version before it.");
            }
            break;
        }
        var before = byVersion[cur.version - 1] || [];
        if (before.length !== 1) {
            return broken("Version " + (cur.version - 1) + " is " + (before.length ? "duplicated" : "missing") + ".");
        }
        if (before[0].fp !== cur.prev_fp) {
            return broken("Version " + (cur.version - 1) + " was changed outside the app.");
        }
        cur = before[0];
    }
    var policy = parsed[top.version + ":" + top.fp];
    if (!policy || !policy.admins.length) {
        return broken("Version " + top.version + " is not a usable policy.");
    }
    return {
        ok: true,
        source: "table",
        version: top.version,
        policy,
        fp: top.fp,
        saved_by: top.saved_by,
        saved_at: top.saved_at,
        problem: "",
        history,
        settings_admins: glassAdmins
    };
}
function planPolicySave(a) {
    var state = a.state || {};
    var user = String(a.user || "").trim();
    function no(code, message) {
        return { ok: false, code, message };
    }
    if (!POLICY_ID_RE.test(user)) {
        return no("NO_USER", "The app did not say who is saving.");
    }
    var glass = (state.settings_admins || []).indexOf(user) !== -1;
    var current = state.policy || null;
    if (state.ok) {
        if (!glass && !(current && current.admins.indexOf(user) !== -1)) {
            return no("NOT_ADMIN", "Only an admin can change the approval policy.");
        }
        if (Number(a.expect_version) !== Number(state.version)) {
            return no("STALE", "The policy was changed (it is now version " + state.version + ") since you opened it. Reload and try again.");
        }
    } else if (!glass) {
        return no("BROKEN", "The approval policy failed its check (" + state.problem + ") Only an admin named in the project settings can save it again.");
    }
    var c = cleanPolicy(a.proposed);
    if (c.error) {
        return no("BAD_POLICY", c.error);
    }
    var p = c.policy;
    if (!p.admins.length) {
        return no("NO_ADMIN", "Keep at least one admin.");
    }
    if (!glass && p.admins.indexOf(user) === -1) {
        return no("OWN_ADMIN", "You cannot take away your own admin role. Ask another admin.");
    }
    var json = JSON.stringify(p);
    if (json.length > POLICY_MAX_CHARS) {
        return no("TOO_LONG", "The policy is too long to keep in one row. Remove some names or people.");
    }
    if (state.ok && state.source === "table" && current && JSON.stringify(current) === json) {
        return no("UNCHANGED", "Nothing changed.");
    }
    var version = Number(state.version || 0) + 1;
    var row = {
        version,
        policy_json: json,
        saved_by: user,
        saved_at: String(a.now || ""),
        prev_fp: state.ok ? state.source === "table" ? state.fp : "" : "reset",
        note: String(a.note || "").replace(/\s+/g, " ").trim().slice(0, 200)
    };
    row.fp = policyFingerprint(row.prev_fp, row);
    return { ok: true, row, head: { version, fp: row.fp }, changes: policyChanges(current, p) };
}
function policyView(state, user, limits) {
    var u = String(user || "").trim();
    var p = state.policy;
    var role = !p ? "" : p.admins.indexOf(u) !== -1 ? "admin" : p.approvers.indexOf(u) !== -1 ? "approver" : p.reviewers === "*" || Array.isArray(p.reviewers) && p.reviewers.indexOf(u) !== -1 ? "reviewer" : "";
    var glass = (state.settings_admins || []).indexOf(u) !== -1;
    return {
        ok: state.ok,
        source: state.source,
        version: state.version,
        problem: state.problem || "",
        policy: p,
        saved_by: state.saved_by || "",
        saved_at: state.saved_at || "",
        history: state.history || [],
        settings_admins: state.settings_admins || [],
        limits: limits || {},
        you: { id: u, role, settings_admin: glass, can_edit: glass || state.ok && role === "admin" }
    };
}
var FIELD_SETTINGS_MAX_CHARS = 3500;
var CUSTOM_FIELD_TYPES = ["text", "number", "date"];
var CUSTOM_FIELDS_MAX = 12;
var FIELD_LABEL_MAX = 40;
var FIELD_GUIDE_MAX = 200;
var CUSTOM_KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;
var CUSTOM_PREFIX = "Custom_";
var FIELD_HIDEABLE = (function() {
    var out = { po_number: 1, vendor_tax_id: 1 };
    ADDRESS_PARTS.forEach(function(p) {
        out["vendor_address_" + p] = 1;
        out["ship_to_address_" + p] = 1;
    });
    return out;
})();
function settingText(s, max) {
    return String(s === void 0 || s === null ? "" : s).replace(/-{2,}\s*(BEGIN|END)\b[^\n]*/gi, "").replace(/\u007b\$/g, "{ $").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function customFieldKey(label) {
    var k = String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
    if (k && !/^[a-z]/.test(k)) {
        k = ("f_" + k).slice(0, 40);
    }
    return k;
}
function builtinFieldLabel(name) {
    var stored = INVOICE_FIELDS[name] || name;
    var t = String(stored).replace(/^Inv_/, "").replace(/_/g, " ");
    return t;
}
function cleanFieldSettings(p) {
    if (typeof p === "string") {
        try {
            p = JSON.parse(p);
        } catch (e2) {
            return { error: "The field settings are not valid JSON." };
        }
    }
    if (!p || typeof p !== "object" || Array.isArray(p)) {
        return { error: "The field settings must be an object." };
    }
    var fields = {}, custom = [], seen = {};
    var inF = p.fields && typeof p.fields === "object" && !Array.isArray(p.fields) ? p.fields : {};
    var keys = Object.keys(inF);
    for (var i = 0; i < keys.length; i++) {
        var name = keys[i], o = inF[name];
        if (!INVOICE_FIELDS[name]) {
            return { error: '"' + settingText(name, 40) + '" is not a built-in field.' };
        }
        if (!o || typeof o !== "object" || Array.isArray(o)) {
            continue;
        }
        var e = {};
        var label = settingText(o.label, FIELD_LABEL_MAX);
        if (label && label !== builtinFieldLabel(name)) {
            e.label = label;
        }
        var guide = settingText(o.guide, FIELD_GUIDE_MAX);
        if (guide) {
            e.guide = guide;
        }
        if (o.hidden === true) {
            if (!FIELD_HIDEABLE[name]) {
                return { error: builtinFieldLabel(name) + " cannot be hidden: the checks read it." };
            }
            e.hidden = true;
        }
        if (Object.keys(e).length) {
            fields[name] = e;
        }
    }
    var inC = Array.isArray(p.custom) ? p.custom : [];
    if (inC.length > CUSTOM_FIELDS_MAX) {
        return { error: "At most " + CUSTOM_FIELDS_MAX + " custom fields." };
    }
    for (var j = 0; j < inC.length; j++) {
        var c = inC[j] || {};
        var cl = settingText(c.label, FIELD_LABEL_MAX);
        if (!cl) {
            return { error: "Custom field " + (j + 1) + " needs a name." };
        }
        var key = String(c.key || "").trim() || customFieldKey(cl);
        if (!CUSTOM_KEY_RE.test(key)) {
            return { error: '"' + cl + '" needs a name that starts with a letter.' };
        }
        if (INVOICE_FIELDS[key] || key === "line_items" || key === "custom_fields") {
            return { error: '"' + cl + '" has the same name as a built-in field.' };
        }
        if (seen[key]) {
            return { error: 'Two custom fields are both called "' + cl + '".' };
        }
        seen[key] = 1;
        var type = CUSTOM_FIELD_TYPES.indexOf(c.type) !== -1 ? c.type : "text";
        custom.push({ key, label: cl, type, required: c.required === true, guide: settingText(c.guide, FIELD_GUIDE_MAX) });
    }
    return { settings: { fields, custom } };
}
function fieldSettingsChanges(before, after) {
    var out = [];
    var b = before || { fields: {}, custom: [] }, a = after || { fields: {}, custom: [] };
    var names = Object.keys(b.fields || {}).concat(Object.keys(a.fields || {})).filter(function(n, i, all) {
        return all.indexOf(n) === i;
    });
    names.forEach(function(n) {
        var x = (b.fields || {})[n] || {}, y = (a.fields || {})[n] || {}, nm = builtinFieldLabel(n);
        if ((x.label || "") !== (y.label || "")) {
            out.push(y.label ? nm + ' shown as "' + y.label + '"' : nm + " label reset");
        }
        if (!!x.hidden !== !!y.hidden) {
            out.push(nm + (y.hidden ? " hidden" : " shown again"));
        }
        if ((x.guide || "") !== (y.guide || "")) {
            out.push(nm + (y.guide ? " guidance changed" : " guidance removed"));
        }
    });
    var bk = {}, ak = {};
    (b.custom || []).forEach(function(c) {
        bk[c.key] = c;
    });
    (a.custom || []).forEach(function(c) {
        ak[c.key] = c;
    });
    (a.custom || []).forEach(function(c) {
        var was = bk[c.key];
        if (!was) {
            out.push("added " + c.label + " (" + c.type + (c.required ? ", required" : "") + ")");
            return;
        }
        if (was.label !== c.label) {
            out.push(was.label + " renamed " + c.label);
        }
        if (was.type !== c.type) {
            out.push(c.label + " is now a " + c.type);
        }
        if (was.required !== c.required) {
            out.push(c.label + (c.required ? " now required" : " no longer required"));
        }
        if ((was.guide || "") !== (c.guide || "")) {
            out.push(c.label + " guidance changed");
        }
    });
    (b.custom || []).forEach(function(c) {
        if (!ak[c.key]) {
            out.push("removed " + c.label);
        }
    });
    return out;
}
function readFieldSettings(rows, head) {
    var list = (Array.isArray(rows) ? rows : []).map(function(r) {
        return {
            version: Number(r && r.version),
            policy_json: String(r && (r.settings_json !== void 0 ? r.settings_json : r.policy_json) || ""),
            saved_by: String(r && r.saved_by || ""),
            saved_at: String(r && r.saved_at || ""),
            prev_fp: String(r && r.prev_fp || ""),
            fp: String(r && r.fp || ""),
            note: String(r && r.note || "")
        };
    }).filter(function(r) {
        return r.version >= 1 && r.version === Math.floor(r.version);
    });
    list.sort(function(a, b) {
        return b.version - a.version;
    });
    var parsed = {};
    list.forEach(function(r) {
        var c = cleanFieldSettings(r.policy_json);
        parsed[r.version + ":" + r.fp] = c.settings || null;
    });
    var history = list.slice(0, 20).map(function(r, i) {
        var prev = list[i + 1];
        return {
            version: r.version,
            saved_by: r.saved_by,
            saved_at: r.saved_at,
            note: r.note,
            reset: r.prev_fp === "reset",
            changes: fieldSettingsChanges(prev ? parsed[prev.version + ":" + prev.fp] : null, parsed[r.version + ":" + r.fp])
        };
    });
    var headV = head && Number(head.version) >= 1 ? Number(head.version) : 0;
    function broken(problem) {
        return {
            ok: false,
            source: "table",
            version: list.length ? list[0].version : headV,
            settings: null,
            fp: list.length ? list[0].fp : "",
            saved_by: "",
            saved_at: "",
            problem,
            history
        };
    }
    if (!list.length) {
        if (headV) {
            return broken("Version " + headV + " of the field settings was saved, but the table holds no versions: rows were deleted outside the app.");
        }
        return { ok: true, source: "none", version: 0, settings: { fields: {}, custom: [] }, fp: "", saved_by: "", saved_at: "", problem: "", history: [] };
    }
    var top = list[0];
    if (list.length > 1 && list[1].version === top.version) {
        return broken("Two versions numbered " + top.version + " were saved at the same moment.");
    }
    if (!headV || headV !== top.version || String(head.fp || "") !== top.fp) {
        return broken("The newest version in the table (" + top.version + ") is not the last one saved (" + (headV || "none") + "): the table was changed outside the app.");
    }
    var byVersion = {};
    list.forEach(function(r) {
        (byVersion[r.version] = byVersion[r.version] || []).push(r);
    });
    var cur = top;
    for (; ; ) {
        if (policyFingerprint(cur.prev_fp, cur) !== cur.fp) {
            return broken("Version " + cur.version + " was changed outside the app.");
        }
        if (cur.prev_fp === "reset") {
            break;
        }
        if (cur.version === 1) {
            if (cur.prev_fp !== "") {
                return broken("Version 1 names a version before it.");
            }
            break;
        }
        var before = byVersion[cur.version - 1] || [];
        if (before.length !== 1) {
            return broken("Version " + (cur.version - 1) + " is " + (before.length ? "duplicated" : "missing") + ".");
        }
        if (before[0].fp !== cur.prev_fp) {
            return broken("Version " + (cur.version - 1) + " was changed outside the app.");
        }
        cur = before[0];
    }
    var settings = parsed[top.version + ":" + top.fp];
    if (!settings) {
        return broken("Version " + top.version + " is not usable field settings.");
    }
    return {
        ok: true,
        source: "table",
        version: top.version,
        settings,
        fp: top.fp,
        saved_by: top.saved_by,
        saved_at: top.saved_at,
        problem: "",
        history
    };
}
function fieldSettingsAdmin(policyState, user) {
    var u = String(user || "").trim();
    if (!u) {
        return false;
    }
    if ((policyState && policyState.settings_admins || []).indexOf(u) !== -1) {
        return true;
    }
    return !!(policyState && policyState.ok && policyState.policy && policyState.policy.admins.indexOf(u) !== -1);
}
function planFieldSettingsSave(a) {
    var state = a.state || {};
    var user = String(a.user || "").trim();
    function no(code, message) {
        return { ok: false, code, message };
    }
    if (!POLICY_ID_RE.test(user)) {
        return no("NO_USER", "The app did not say who is saving.");
    }
    if (!fieldSettingsAdmin(a.policy, user)) {
        return no("NOT_ADMIN", "Only an admin can change the fields.");
    }
    if (state.ok && Number(a.expect_version) !== Number(state.version)) {
        return no("STALE", "The fields were changed (now version " + state.version + ") since you opened them. Reload and try again.");
    }
    var c = cleanFieldSettings(a.proposed);
    if (c.error) {
        return no("BAD_SETTINGS", c.error);
    }
    var s = c.settings;
    var json = JSON.stringify(s);
    if (json.length > FIELD_SETTINGS_MAX_CHARS) {
        return no("TOO_LONG", "The field settings are too long to keep in one row. Shorten some guidance or remove a field.");
    }
    if (state.ok && state.settings && JSON.stringify(state.settings) === json) {
        return no("UNCHANGED", "Nothing changed.");
    }
    var version = Number(state.version || 0) + 1;
    var row = {
        version,
        settings_json: json,
        saved_by: user,
        saved_at: String(a.now || ""),
        prev_fp: state.ok ? state.source === "table" ? state.fp : "" : "reset",
        note: settingText(a.note, 200)
    };
    row.fp = policyFingerprint(row.prev_fp, { version: row.version, policy_json: row.settings_json, saved_by: row.saved_by, saved_at: row.saved_at, note: row.note });
    return { ok: true, row, head: { version, fp: row.fp }, changes: fieldSettingsChanges(state.ok ? state.settings : null, s) };
}
function builtinFieldList() {
    return Object.keys(INVOICE_FIELDS).map(function(n) {
        return {
            name: n,
            stored: INVOICE_FIELDS[n],
            label: builtinFieldLabel(n),
            hideable: !!FIELD_HIDEABLE[n],
            required: INVOICE_REQUIRED.indexOf(n) !== -1
        };
    });
}
function fieldSettingsView(state, policyState, user) {
    return {
        ok: state.ok,
        source: state.source,
        version: state.version,
        problem: state.problem || "",
        settings: state.settings,
        saved_by: state.saved_by || "",
        saved_at: state.saved_at || "",
        history: state.history || [],
        builtins: builtinFieldList(),
        types: CUSTOM_FIELD_TYPES,
        max_custom: CUSTOM_FIELDS_MAX,
        you: { id: String(user || "").trim(), can_edit: fieldSettingsAdmin(policyState, user) }
    };
}
function fieldsPromptBlock(state) {
    var s = state && state.ok ? state.settings : null;
    if (!s) {
        return "";
    }
    var out = [];
    var guides = Object.keys(s.fields || {}).filter(function(n) {
        return s.fields[n].guide && !s.fields[n].hidden;
    });
    if ((s.custom || []).length) {
        out.push('Also return "custom_fields": an object with exactly these keys, each copied exactly as printed, or null when the page does not print it:');
        s.custom.forEach(function(c) {
            out.push('- "' + c.key + '": ' + (c.type === "number" ? "number | null, a plain number" : "string | null" + (c.type === "date" ? ", the date exactly as printed" : "")) + " // " + c.label + (c.guide ? ". " + c.guide : ""));
        });
    }
    if (guides.length) {
        out.push("Where to find fields on these documents:");
        guides.forEach(function(n) {
            out.push("- " + n + ": " + s.fields[n].guide);
        });
    }
    return out.length ? "FIELDS SET BY THE ACCOUNTS TEAM\n" + out.join("\n") + "\n\n" : "";
}
function applyFieldSettingsToRecord(state, ex, fields, v, tokens, raw, floor, noText) {
    if (!state) {
        return;
    }
    if (!state.ok) {
        v.errors.push({
            field: "fields",
            code: "FIELD_SETTINGS_BROKEN",
            message: "The field settings failed their check (" + (state.problem || "unknown problem") + ") An admin must save them again."
        });
        v.route = "needs_review";
        return;
    }
    var s = state.settings || {};
    var custom = s.custom || [];
    if (!custom.length) {
        return;
    }
    var got = ex.custom_fields && typeof ex.custom_fields === "object" && !Array.isArray(ex.custom_fields) ? ex.custom_fields : {};
    var failed = false, noted = false;
    custom.forEach(function(c) {
        var name = CUSTOM_PREFIX + c.key, val = got[c.key];
        if (c.type === "number") {
            var n = parseMoney(val);
            val = n === null ? null : n;
        }
        var blank = val === void 0 || val === null || String(val).trim() === "";
        if (blank) {
            if (c.required) {
                v.errors.push({ field: name, code: "CUSTOM_FIELD_MISSING", message: c.label + " was not found" });
                failed = true;
            }
            return;
        }
        if (typeof val === "string") {
            val = val.replace(/\s+/g, " ").trim().slice(0, 300);
        }
        var conf = null;
        if (!noText) {
            if (c.type === "date") {
                conf = dateConfidence(raw, val);
            }
            if (conf === null) {
                conf = invoiceFieldConfidence(tokens, val, name, raw);
                var whole = typeof val === "string" ? exactRunConfidence(tokens, val, raw) : null;
                if (whole !== null && (conf === null || whole > conf)) {
                    conf = whole;
                }
            }
        }
        fields[name] = { v: val, c: noText ? null : conf };
        if (c.type === "date") {
            var d = parseInvoiceDate(val, true);
            if (d && d.iso) {
                fields[name].iso = d.iso;
            }
        }
        if (noText) {
            return;
        }
        if (conf === null || conf < floor) {
            if (c.required) {
                v.errors.push({
                    field: name,
                    code: "CUSTOM_FIELD_UNSURE",
                    value: String(val),
                    message: conf === null ? c.label + ' "' + val + '" could not be found on the page' : c.label + " was read at " + Math.round(conf * 100) + "%"
                });
                failed = true;
            } else {
                v.low_confidence_fields.push({ field: name, confidence: conf === null ? 0 : conf, required: false });
                noted = true;
            }
        }
    });
    v.checks.custom = failed ? "f" : noted ? "w" : "p";
    if (failed) {
        v.route = "needs_review";
    }
}
function hideFields(state, ex) {
    var s = state && state.ok ? state.settings : null;
    if (!s) {
        return [];
    }
    var hidden = Object.keys(s.fields || {}).filter(function(n) {
        return s.fields[n].hidden && FIELD_HIDEABLE[n];
    });
    hidden.forEach(function(n) {
        delete ex[n];
    });
    return hidden;
}
module.exports = {
    sha256Hex,
    policyFingerprint,
    cleanPolicy,
    policyChanges,
    readPolicyVersions,
    planPolicySave,
    policyView,
    POLICY_MAX_CHARS,
    ROLE_RANK,
    PAYMENT_FIELDS,
    BANK_HOLDS,
    AMOUNT_HOLDS,
    OVERRIDE_REASON_MIN,
    readApprovalPolicy,
    roleOf,
    touchedPayment,
    standingApprovals,
    approvalsNeeded,
    bankVerifiedBy,
    decisionGate,
    ON_FILE_HOLDS,
    gateFindings,
    npiCheckDigit,
    npiValid,
    UNMARKED,
    tokenise,
    normaliseWord,
    ocrConfidence,
    DEFAULT_FLOOR,
    readFloor,
    npiBearing,
    detectMultipleDocuments,
    MONEY_TOLERANCE,
    classifyVariance,
    SIGN_AGNOSTIC_TOTALS,
    totalsDiffer,
    pageGroups,
    parseMoney,
    CURRENCY_SYMBOLS,
    DOLLAR_COUNTRIES,
    currencyCode,
    round2,
    invoiceLineBalances,
    invoiceTotalsFindings,
    taxRateFinding,
    MONTHS,
    isoDate,
    parseInvoiceDate,
    termsDays,
    dueDateFinding,
    ukVatValid,
    ibanValid,
    sortCodeValid,
    abaRoutingValid,
    companyKey,
    vendorIsCustomer,
    COMPANY_SUFFIX,
    billedToOtherCompany,
    invoiceKey,
    INVOICE_REQUIRED,
    NOT_PAYABLE_KINDS,
    NOT_A_BILL_KINDS,
    validateInvoice,
    tokeniseRaw,
    CURRENCY_PRINTED,
    currencyConfidence,
    dateConfidence,
    BANK_FIELDS,
    exactRunConfidence,
    invoiceFieldConfidence,
    invoiceBankRef,
    INVOICE_FIELDS,
    ADDRESS_ROLES,
    ADDRESS_PARTS,
    flattenAddresses,
    INVOICE_LINES_STORED,
    DEFAULT_AUTO_APPROVE_LIMITS,
    isUnitedStates,
    readApprovalLimits,
    DEFAULT_OWN_COMPANY_NAMES,
    readListSetting,
    readNumberSetting,
    remitToIsBillTo,
    billToName,
    looksLikeDocumentNumber,
    shapeInvoiceRecord,
    AMOUNT_FIELDS,
    needsAmountsRetry,
    amountsGapHint,
    amountFigures,
    mergeAmountsRetry,
    PAYMENT_KINDS,
    TRUSTED_STATES,
    bankTrusted,
    summaryKey,
    summaryPaidKeys,
    keyNumber,
    keyVendor,
    nearDuplicate,
    priorFindings,
    applyPriorFindings,
    recheckAfterWrite,
    backfillPriorFindings,
    backfillApprovalLimits,
    LOOKALIKE,
    foldLookalikes,
    TEXT_LAYER_MIN_AGREEMENT,
    TEXT_LAYER_CONFIDENCE,
    correctFromTextLayer,
    TEXT_LAYER_MAX_CHARS,
    textLayerFor,
    withTextLayer,
    humanCorrections,
    humanBoxes,
    boxPlace,
    humanConfirmations,
    LINES_REVIEW_FIELD,
    humanLineCorrection,
    lineCorrectionShape,
    correctionShape,
    VENDOR_MEMORY_MAX_CHARS,
    promptSafeName,
    vendorMemory,
    INVOICE_CHECK_IDS,
    totalsCheckable,
    invoiceChecksRun,
    invoiceRegressionCase,
    reviseAfterReview,
    runInvoiceRegression,
    invoiceRegressionSet,
    checkInvoiceRegressions,
    evidenceWords,
    round4,
    unionBox,
    locateField,
    pageWords,
    addressPartAccept,
    invoiceFieldBoxes,
    backfillFieldBoxes,
    rowsNeedingBoxes,
    CELL_MAX_CHARS,
    fitFieldsToCell,
    transcriptFromWords,
    evidenceFromWords,
    refreshFromReread,
    rowsNeedingReread,
    LEARN_MIN_TIMES,
    LEARNED_FIELDS,
    learnNorm,
    looseVendorKey,
    linePattern,
    compactLine,
    lineFromCompact,
    listedRow,
    readOf,
    rowReadVendor,
    fieldObservation,
    lineEdits,
    learnedFixes,
    linesReconcile,
    applyLearnedFixes,
    learnedFixMessage,
    WORKED_EXAMPLE_MAX_CHARS,
    wordsOnly,
    nameWords,
    workedExampleFor,
    workedExampleText,
    linesFromExample,
    evidenceRecord,
    FIELD_SETTINGS_MAX_CHARS,
    CUSTOM_FIELD_TYPES,
    CUSTOM_FIELDS_MAX,
    CUSTOM_PREFIX,
    FIELD_HIDEABLE,
    settingText,
    customFieldKey,
    builtinFieldLabel,
    cleanFieldSettings,
    fieldSettingsChanges,
    readFieldSettings,
    fieldSettingsAdmin,
    planFieldSettingsSave,
    builtinFieldList,
    fieldSettingsView,
    fieldsPromptBlock,
    applyFieldSettingsToRecord,
    hideFields
};
