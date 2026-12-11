"""Finite decimal parsing and comparison. No binary floating point arithmetic."""
import re
from fractions import Fraction
from .common import CheckError, exact

MAGNITUDES = {"k": 1000, "K": 1000, "thousand": 1000,
              "M": 1000000, "million": 1000000, "bn": 1000000000, "billion": 1000000000,
              "萬": 10**4, "万": 10**4, "百萬": 10**6, "百万": 10**6, "千萬": 10**7, "千万": 10**7,
              "億": 10**8, "亿": 10**8, "千億": 10**11, "千亿": 10**11, "萬億": 10**12, "万亿": 10**12}
ZH_CURRENCY = {"美元":"USD", "港元":"HKD", "港幣":"HKD", "港币":"HKD", "人民幣":"CNY", "人民币":"CNY",
               "歐元":"EUR", "欧元":"EUR", "英鎊":"GBP", "英镑":"GBP", "日圓":"JPY", "日元":"JPY",
               "澳門元":"MOP", "澳门元":"MOP", "元":"yuan"}
DECIMAL = re.compile(r"(?P<sign>[+-]?)(?P<int>\d+(?:,\d{3})*|)(?:\.(?P<frac>\d+))?(?:[eE](?P<exp>[+-]?\d+))?\Z")


def guard(value, bits=4096):
    if abs(value.numerator).bit_length() > bits or value.denominator.bit_length() > bits:
        raise CheckError("numeric_complexity_exceeded")
    return value


def decimal(text):
    if not isinstance(text, str) or len(text) > 128:
        raise CheckError("numeric_domain_exceeded")
    match = DECIMAL.fullmatch(text)
    if not match or not (match["int"] or match["frac"]):
        raise CheckError("invalid_numeric")
    whole = match["int"].replace(",", "") or "0"
    if "," in match["int"] and not re.fullmatch(r"\d{1,3}(?:,\d{3})+", match["int"]):
        raise CheckError("invalid_numeric")
    fraction = match["frac"] or ""
    exp_text = match["exp"] or "0"
    if len(exp_text.lstrip("+-")) > 4:
        raise CheckError("numeric_domain_exceeded")
    exp = int(exp_text) - len(fraction)
    digits = (whole + fraction).lstrip("0")
    if not digits:
        return Fraction(0), Fraction(10) ** (int(exp_text) - len(fraction)) if abs(int(exp_text) - len(fraction)) <= 100 else _domain()
    trailing = len(digits) - len(digits.rstrip("0"))
    coefficient = digits.rstrip("0")
    normalized_exp = exp + trailing
    if len(coefficient) > 34 or abs(normalized_exp) > 100 or abs(exp) > 228:
        raise CheckError("numeric_domain_exceeded")
    value = int(coefficient) * Fraction(10) ** normalized_exp
    if match["sign"] == "-":
        value = -value
    return value, Fraction(10) ** exp


def _domain():
    raise CheckError("numeric_domain_exceeded")


def parse_literal(literal):
    if len(literal) > 160:
        raise CheckError("numeric_domain_exceeded")
    text = literal.strip().replace("−", "-")
    if text.startswith('(') != text.endswith(')'):
        raise CheckError('invalid_numeric')
    negative = text.startswith("(") and text.endswith(")")
    if negative:
        text = text[1:-1].strip()
    currency = None
    if text and text[0] in "$€£":
        currency, text = {"$": "dollar", "€": "EUR", "£": "GBP"}[text[0]], text[1:].strip()
    text = text.replace("％", "%")
    zh_currency = re.search(r"(澳門元|澳门元|美元|港元|港幣|港币|人民幣|人民币|歐元|欧元|英鎊|英镑|日圓|日元|元)$", text)
    if zh_currency and currency is None:
        currency, text = ZH_CURRENCY[zh_currency[1]], text[:zh_currency.start()].strip()
    unit = None
    if re.search(r"(?:percentage points?|percent(?:age)? points?|pp|個百分點|个百分点|百分點|百分点)\s*$", text, re.I):
        unit = "pp"
        text = re.sub(r"(?:percentage points?|percent(?:age)? points?|pp|個百分點|个百分点|百分點|百分点)\s*$", "", text, flags=re.I).strip()
    elif text.endswith("%"):
        unit, text = "percent", text[:-1].strip()
    elif re.search(r"\s+percent$", text, re.I):
        unit, text = "percent", re.sub(r"\s+percent$", "", text, flags=re.I)
    magnitude = None
    match = re.search(r"\s*(thousand|million|billion|bn|[kKM])$", text)
    if match:
        magnitude, text = match[1], text[:match.start()].strip()
        if re.search(r"[eE]", text):
            raise CheckError("unsupported_numeric_scale")
    zh_magnitude = re.search(r"\s*(萬億|万亿|千億|千亿|億|亿|千萬|千万|百萬|百万|萬|万)$", text)
    if zh_magnitude and magnitude is None:
        magnitude, text = zh_magnitude[1], text[:zh_magnitude.start()].strip()
        if re.search(r"[eE]", text):
            raise CheckError("unsupported_numeric_scale")
    if re.fullmatch(r"[+-]?\d{1,3}(?: \d{3})+(?:\.\d+)?", text):
        text = text.replace(" ", ",")
    if re.search(r"[a-zA-Z万亿萬億]", re.sub(r"[eE][+-]?\d+$", "", text)):
        raise CheckError("unsupported_numeric_scale")
    value, quantum = decimal(text)
    factor = Fraction(MAGNITUDES.get(magnitude, 1))
    if unit in {"percent", "pp"}:
        factor /= 100
    if negative:
        value = -value
    return {"value": guard(value * factor), "q": guard(quantum * factor), "number": text,
            "unit": unit, "currency": currency, "magnitude": magnitude,
            "factor": factor, "integer": "." not in text and "e" not in text.lower()}


def source_value(raw, column):
    if raw in (column.get("missing_values") or [""]):
        raise CheckError("missing_value")
    parsed = parse_literal(raw)
    # A source percent sign and input_scale must describe the SAME conversion, once.
    scale, _ = decimal(column["input_scale"])
    if parsed["unit"] == "percent":
        if column.get("unit") != "ratio" or scale != Fraction(1, 100):
            raise CheckError("unit_scale_unknown")
        value = parsed["value"]
    else:
        value = parsed["value"] * scale
    if parsed["currency"] not in (None, "dollar", column.get("unit")):
        raise CheckError("unit_incompatible")
    # Revalidate normalized decimal bounds after scaling, including powers of ten.
    n, d = abs(value.numerator), value.denominator
    p2 = p5 = 0
    while d % 2 == 0:
        p2, d = p2 + 1, d // 2
    while d % 5 == 0:
        p5, d = p5 + 1, d // 5
    if d != 1:
        raise CheckError("invalid_scale")
    places = max(p2, p5)
    coef = str(n * 2 ** (places - p2) * 5 ** (places - p5))
    trim = len(coef) - len(coef.rstrip("0")) if n else 0
    if n and (len(coef.rstrip("0")) > 34 or abs(-places + trim) > 100):
        raise CheckError("numeric_domain_exceeded")
    return guard(value)


def quantize(value, q, convention):
    if q <= 0:
        raise CheckError("invalid_quantum")
    sign = -1 if value < 0 else 1
    grid = abs(value / q)
    whole, rem = divmod(grid.numerator, grid.denominator)
    if rem * 2 > grid.denominator or (rem * 2 == grid.denominator and
            (convention == "half_up" or whole % 2 == 1)):
        whole += 1
    return sign * whole * q


def compare(expected, parsed, column, comparator="eq", approximation="none", override=None):
    q, written = parsed["q"], parsed["value"]
    warnings = []
    origin, predicate, action_ref = "literal", "quantized_eq", None
    if approximation != "none":
        if override:
            q, _ = decimal(override["quantum"])
            predicate = override.get("predicate", "abs_le_q")
            action_ref, origin = override.get("action_id"), "action"
            if override.get('reason') == 'confirmed_significant_figures':
                warnings.append('inferred_significant_figures')
        elif parsed["integer"] and parsed["number"].replace(",", "").endswith("0") and column.get("approx_trailing_zero_policy") != "last_digit":
            digits = parsed["number"].replace(",", "").lstrip("+-")
            if column.get("approx_trailing_zero_policy") != "significant_figures" or not written:
                raise CheckError("ambiguous_precision")
            trailing = len(digits) - len(digits.rstrip("0"))
            q = Fraction(10) ** trailing * parsed["factor"]
            origin = "column_significant_figures"
            warnings.append("inferred_significant_figures")
        else:
            predicate = "abs_le_q"
    if q <= 0:
        raise CheckError("invalid_quantum")
    conventional = column.get("rounding_convention", "midpoint_compatible")
    choices = sorted({quantize(expected, q, c) for c in
                      (["half_up", "half_even"] if conventional == "midpoint_compatible" else [conventional])})
    if len(choices) > 1 and comparator == "eq" and predicate == "quantized_eq":
        warnings.append("midpoint_rounding_convention")
    if comparator == "eq":
        passed = abs(expected - written) <= q if predicate == "abs_le_q" else written in choices
        if (not passed and approximation == "none" and parsed["integer"] and origin == "literal"
                and parsed["value"] != 0 and parsed["number"].replace(",", "").endswith("0")
                and column.get("approx_trailing_zero_policy", "unresolved") != "last_digit"):
            digits = parsed["number"].replace(",", "").lstrip("+-")
            coarse = Fraction(10) ** (len(digits) - len(digits.rstrip("0"))) * parsed["factor"]
            conventions = ["half_up", "half_even"] if conventional == "midpoint_compatible" else [conventional]
            if written in {quantize(expected, coarse, c) for c in conventions}:
                raise CheckError("ambiguous_precision")
    else:
        passed = {"gt": expected > written, "gte": expected >= written,
                  "lt": expected < written, "lte": expected <= written}[comparator]
    return passed, warnings, {"effective_quantum": exact(q), "quantum_origin": origin,
        "predicate": predicate, "action_ref": action_ref, "accepted_values": [exact(x) for x in choices],
        "rounding_convention": conventional,
        "matching_conventions": [c for c in (["half_up", "half_even"] if conventional == "midpoint_compatible" else [conventional]) if quantize(expected,q,c)==written] if predicate=="quantized_eq" and comparator=="eq" else []}
