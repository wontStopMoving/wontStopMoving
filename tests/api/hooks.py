"""Additions to Schemathesis for the generated requests. See docs/security-testing.md."""

import itertools
import os
import re
from urllib.parse import urlsplit

import schemathesis

INTERNAL = re.compile(os.environ["INTERNAL"])  # The same words checks.mjs looks for
visitors = itertools.count(1 << 31)  # Lower numbers belong to checks.mjs
senders = set()


def has_outer_spaces(value):
    if isinstance(value, str):
        return value.strip().strip("\ufeff") != value  # JavaScript's trim() removes \ufeff too
    parts = value.values() if isinstance(value, dict) else value if isinstance(value, list) else []
    return any(map(has_outer_spaces, parts))


@schemathesis.hook
def filter_body(context, body):
    # The forms remove spaces at both ends before they check a text. One that looks too long can be fine then.
    return not has_outer_spaces(body)


@schemathesis.hook
def before_call(context, case, kwargs):
    if urlsplit(case.operation.base_url).hostname != "127.0.0.1":
        raise RuntimeError("Only the site on this machine may be tested")
    # Each request comes from another visitor, or most answers would be "too many requests".
    n = next(visitors)
    case.headers = {**(case.headers or {}), "X-Forwarded-For": f"2001:db8:{n >> 16:x}:{n & 0xFFFF:x}::1"}
    # The contact form also takes only a few messages from each email address.
    email = case.body.get("email") if isinstance(case.body, dict) else None
    if isinstance(email, str):
        if email in senders:
            case.body = {**case.body, "email": f"{n}{email}"}
        senders.add(email)


@schemathesis.check
def nothing_internal_in_answer(ctx, response, case):
    found = INTERNAL.search(response.text)
    if found and found.group() not in f"{case.body} {case.query} {case.path_parameters}":
        raise AssertionError(f"The answer shows {found.group()!r}")
