#!/usr/bin/env python3
"""#598: while a rollback to a release with Java is possible, migrations only expand the schema.

A rollback starts the earlier release's Java on the schema the newer release left (deploy.sh rolls back the images, not
the database). That Java must still find every table, column and type it maps, must still be able to insert the rows it
inserts, and must not trip on a constraint it didn't know. So, until the date in .github/java-rollback-until (or for as
long as it says `open`), a new migration may not:

- drop or rename a table, view, type, schema or column, or drop a column's default;
- change a column's type, or make a column NOT NULL;
- add a NOT NULL column without a DEFAULT (Java's inserts don't name it);
- add a constraint, or a unique index on a table it didn't create, unless it replaces a constraint of the same name
  that the same migration drops (a CHECK widened with a new value);
- carry a `-- contract:` line (the marker for a step that removes what the old code still uses).

A migration that is safe anyway says why on a line `-- java-rollback-safe: <why>`; the review reads that line.

Usage: check-expand-only.py <file>...   (exit 1 on a finding)   |   check-expand-only.py --self-test
"""
import re
import sys

SAFE = re.compile(r"^\s*--\s*java-rollback-safe:\s*\S", re.M | re.I)
CONTRACT = re.compile(r"^\s*--\s*contract:", re.M | re.I)


def strip_comments(sql: str) -> str:
    sql = re.sub(r"/\*.*?\*/", " ", sql, flags=re.S)
    sql = re.sub(r"--[^\n]*", " ", sql)
    return re.sub(r"'(?:[^']|'')*'", "''", sql)  # string literals can't trip the rules


def split_top(text: str, sep: str) -> list[str]:
    """Splits on `sep` outside parentheses."""
    parts, depth, cur = [], 0, []
    for ch in text:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == sep and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur))
    return [p.strip() for p in parts if p.strip()]


NAME = r'(?:"[^"]+"|[\w.]+)'


def findings(sql: str) -> list[str]:
    if SAFE.search(sql):
        return []
    out = []
    if CONTRACT.search(sql):
        out.append("a `-- contract:` step: it removes what the old release's Java still uses")
    body = strip_comments(sql)
    statements = split_top(body, ";")
    created = {m.group(1).lower() for m in re.finditer(rf"\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?({NAME})", body, re.I)}
    dropped = {m.group(1).lower() for m in re.finditer(rf"\bdrop\s+constraint\s+(?:if\s+exists\s+)?({NAME})", body, re.I)}
    for st in statements:
        flat = " ".join(st.split())
        low = flat.lower()
        gone = re.match(r"drop\s+(table|materialized\s+view|view|type|domain|schema)\b", low)
        if gone:
            out.append(f"drops a {gone.group(1)}: {flat[:80]}")
            continue
        if re.search(r"\brename\b", low) and low.startswith("alter "):
            out.append(f"renames: {flat[:80]}")
            continue
        m = re.match(rf"alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?({NAME})\s+(.*)$", flat, re.I | re.S)
        if not m:
            ix = re.match(rf"create\s+unique\s+index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?{NAME}?\s*on\s+(?:only\s+)?({NAME})", flat, re.I)
            if ix and ix.group(1).lower() not in created:
                out.append(f"a unique index on {ix.group(1)}, which the old Java's inserts don't know: {flat[:80]}")
            continue
        table = m.group(1).lower()
        for action in split_top(m.group(2), ","):
            a = action.lower()
            if re.match(r"drop\s+constraint\b", a) or re.match(r"alter\s+(column\s+)?\S+\s+drop\s+not\s+null", a):
                continue  # relaxing: the old Java's writes still pass
            if re.match(r"drop\s+(column\s+)?(?!constraint\b)", a):
                out.append(f"drops a column of {table}: {action[:80]}")
            elif re.match(r"alter\s+(column\s+)?\S+\s+(set\s+data\s+)?type\b", a):
                out.append(f"changes a column's type in {table}: {action[:80]}")
            elif re.match(r"alter\s+(column\s+)?\S+\s+set\s+not\s+null", a):
                out.append(f"makes a column of {table} NOT NULL: {action[:80]}")
            elif re.match(r"alter\s+(column\s+)?\S+\s+drop\s+default", a):
                out.append(f"drops a default in {table}: {action[:80]}")
            elif re.match(r"add\s+(column\s+)?(?!constraint\b|primary\b|unique\b|check\b|foreign\b)", a):
                if re.search(r"\bnot\s+null\b", a) and not re.search(r"\bdefault\b", a) and not re.search(r"\bgenerated\b", a):
                    out.append(f"adds a NOT NULL column to {table} with no DEFAULT: {action[:80]}")
            elif re.match(r"add\s+(constraint\s+(" + NAME + r")\s+)?(check|unique|foreign|primary|exclude)\b", a):
                cm = re.match(r"add\s+constraint\s+(" + NAME + r")", a)
                if table in created or (cm and cm.group(1).lower() in dropped):
                    continue
                out.append(f"adds a constraint to {table} that the old Java's writes may break: {action[:80]}")
    return out


CASES = [
    ("CREATE TABLE x.t (id uuid PRIMARY KEY, n text NOT NULL);", 0),
    ("ALTER TABLE x.t ADD COLUMN n text;", 0),
    ("ALTER TABLE x.t ADD COLUMN n text NOT NULL DEFAULT '';", 0),
    ("ALTER TABLE x.t ADD COLUMN n text NOT NULL;", 1),
    ("ALTER TABLE x.t DROP COLUMN n;", 1),
    ("ALTER TABLE x.t DROP n;", 1),
    ("ALTER TABLE x.t RENAME COLUMN a TO b;", 1),
    ("ALTER TABLE x.t ALTER COLUMN n TYPE bigint;", 1),
    ("ALTER TABLE x.t ALTER COLUMN n SET NOT NULL;", 1),
    ("ALTER TABLE x.t ALTER COLUMN n DROP NOT NULL;", 0),
    ("ALTER TABLE x.t ALTER COLUMN n DROP DEFAULT;", 1),
    ("DROP TABLE x.t;", 1),
    ("DROP INDEX x.i;", 0),
    ("ALTER TABLE x.t DROP CONSTRAINT ck_t_kind, ADD CONSTRAINT ck_t_kind CHECK (kind IN ('A', 'B', 'C'));", 0),
    ("ALTER TABLE x.t ADD CONSTRAINT ck_new CHECK (n > 0);", 1),
    ("CREATE UNIQUE INDEX i ON x.t (n);", 1),
    ("CREATE TABLE x.u (n text); CREATE UNIQUE INDEX i ON x.u (n);", 0),
    ("-- contract: drop the old column\nSELECT 1;", 1),
    ("-- java-rollback-safe: nothing in Java maps x.t (Rust-only)\nDROP TABLE x.t;", 0),
    ("UPDATE x.t SET n = 'DROP TABLE y' WHERE n IS NULL;", 0),
    ("ALTER TABLE x.t ADD COLUMN at timestamptz NOT NULL GENERATED ALWAYS AS (now()) STORED;", 0),
]


def self_test() -> int:
    bad = 0
    for sql, want in CASES:
        got = len(findings(sql))
        if (got > 0) != (want > 0):
            print(f"FAIL: {sql!r}: {got} finding(s), wanted {'some' if want else 'none'}: {findings(sql)}")
            bad = 1
    print("self-test", "failed" if bad else f"ok ({len(CASES)} cases)")
    return bad


def main(argv: list[str]) -> int:
    if argv == ["--self-test"]:
        return self_test()
    fail = 0
    for path in argv:
        with open(path, encoding="utf-8") as f:
            for why in findings(f.read()):
                print(f"::error file={path}::Not expand-only while a rollback to Java is possible: {why}. "
                      "Split it (expand now, contract after .github/java-rollback-until), or say why it's safe on a "
                      "`-- java-rollback-safe: <why>` line.")
                fail = 1
    return fail


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
