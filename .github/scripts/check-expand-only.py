#!/usr/bin/env python3
"""#598: while a rollback to a release with Java is possible, migrations only expand the schema.

A rollback starts the earlier release's Java on the schema the newer release left (deploy.sh rolls back the images, not
the database). That Java must still find every table, column and type it maps, must still be able to insert the rows it
inserts, and must not trip on a constraint, trigger or permission it didn't know. So, until the date in
.github/java-rollback-until (or for as long as it says `open`), a new migration may not:

- drop or rename a table, view, type, domain, schema, sequence, function, procedure or extension, drop a column or a
  column's default, or move a table to another schema;
- change a column's type, or make a column NOT NULL;
- add a NOT NULL column without a DEFAULT (Java's inserts don't name it);
- add a constraint, a unique index or a trigger on a table it didn't create, unless the constraint replaces one of the
  same name that the same migration drops (a CHECK widened with a new value);
- turn on row level security, or REVOKE;
- run DDL out of sight: a DO block or a function or procedure body that drops, alters, renames, truncates or EXECUTEs;
- carry a `-- contract:` line (the marker for a step that removes what the old code still uses).

A statement that is safe anyway says why on a comment line just before it, `-- java-rollback-safe: <why>`. The line
covers that one statement only, and each one honoured is printed as a warning for the review. A column type change
that isn't a contraction (the same type and length, another collation, say) says so with `-- not-a-contraction: <why>`
instead: check-migrations.sh's expand/contract rule (#1604) accepts that marker too, for type changes only, so one
line serves both. Neither rule accepts the other's other escape: `java-rollback-safe` never stands in for a
`-- contract: #N`, and a contract step never passes here.

Not covered here: data changes. An UPDATE that rewrites a stored format, or a CHECK widened with a value the old Java's
enums don't have, passes this script; the old Java survives those by its readers, which skip values they don't know
(the entities' @SQLRestriction and KnownValues, #598).

Usage: check-expand-only.py <file>...   (exit 1 on a finding)   |   check-expand-only.py --self-test
"""
import re
import sys

HATCH = re.compile(r"^\s*--\s*java-rollback-safe:\s*(\S.*)$", re.I)
SAME_TYPE = re.compile(r"^\s*--\s*not-a-contraction:\s*(\S.*)$", re.I)
TYPE_CHANGE = "changes a column's type"
CONTRACT = re.compile(r"^\s*--\s*contract:", re.I)
OUT_OF_SIGHT = re.compile(r"\b(drop|alter|rename|truncate|execute)\b", re.I)
PART = r'(?:"[^"]+"|\w+)'
NAME = rf"{PART}(?:\s*\.\s*{PART})*"


def norm(name: str) -> str:
    return re.sub(r"\s+", "", name).replace('"', "").lower()


class Statement:
    def __init__(self) -> None:
        self.text: list[str] = []   # comments gone, literals emptied, $-bodies as $$
        self.comments: list[str] = []   # the comments before it (and inside it)
        self.bodies: list[str] = []   # its dollar-quoted bodies

    @property
    def sql(self) -> str:
        return " ".join("".join(self.text).split())


def statements(sql: str) -> list[Statement]:
    """Splits on `;` outside strings, comments and dollar-quoted bodies, keeping each statement's comments."""
    out, cur, i, n, depth = [], Statement(), 0, len(sql), 0
    while i < n:
        ch = sql[i]
        if sql.startswith("--", i):
            end = sql.find("\n", i)
            end = n if end < 0 else end
            cur.comments.append(sql[i:end])
            i = end
        elif sql.startswith("/*", i):
            end = sql.find("*/", i + 2)
            end = n if end < 0 else end + 2
            cur.comments.append(sql[i:end])
            cur.text.append(" ")
            i = end
        elif ch == "'":
            j = i + 1
            while j < n:
                if sql[j] == "'" and j + 1 < n and sql[j + 1] == "'":
                    j += 2
                elif sql[j] == "'":
                    break
                else:
                    j += 1
            cur.text.append("''")
            i = j + 1
        elif ch == "$" and (m := re.match(r"\$(\w*)\$", sql[i:])) and not (i and (sql[i - 1].isalnum() or sql[i - 1] == "_")):
            tag = m.group(0)
            end = sql.find(tag, i + len(tag))
            end = n if end < 0 else end
            cur.bodies.append(sql[i + len(tag):end])
            cur.text.append("$$")
            i = end + len(tag)
        else:
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
            if ch == ";" and depth == 0:
                out.append(cur)
                cur = Statement()
            else:
                cur.text.append(ch)
            i += 1
    out.append(cur)
    return [s for s in out if s.sql or s.comments]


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


def problems(st: Statement, created: set[str], dropped: set[str]) -> list[str]:
    flat = st.sql
    low = flat.lower()
    short = flat[:80]
    if not flat:
        return []
    if re.match(r"(do|create\s+(or\s+replace\s+)?(function|procedure))\b", low):
        hidden = [m.group(1).upper() for b in st.bodies if (m := OUT_OF_SIGHT.search(b))]
        return [f"a body that runs {hidden[0]} out of sight: {short}"] if hidden else []
    gone = re.match(r"drop\s+(table|materialized\s+view|view|type|domain|schema|sequence|function|procedure|extension)\b", low)
    if gone:
        return [f"drops a {gone.group(1)}: {short}"]
    if re.match(r"revoke\b", low):
        return [f"revokes a permission: {short}"]
    if low.startswith("alter ") and re.search(r"\brename\b", low):
        return [f"renames: {short}"]
    trigger = re.match(rf"create\s+(or\s+replace\s+)?(constraint\s+)?trigger\s+{NAME}\s+.*?\bon\s+({NAME})", flat, re.I | re.S)
    if trigger:
        table = norm(trigger.group(3))
        return [] if table in created else [f"a trigger on {table}, which the old Java's writes don't expect: {short}"]
    index = re.match(rf"create\s+unique\s+index\s+(?:concurrently\s+)?(?:if\s+not\s+exists\s+)?(?:{NAME}\s+)?on\s+(?:only\s+)?({NAME})",
                     flat, re.I)
    if index:
        table = norm(index.group(1))
        return [] if table in created else [f"a unique index on {table}, which the old Java's inserts don't know: {short}"]
    m = re.match(rf"alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?({NAME})\s+(.*)$", flat, re.I | re.S)
    if not m:
        return []
    table, out = norm(m.group(1)), []
    for action in split_top(m.group(2), ","):
        a = action.lower()
        if re.match(r"drop\s+constraint\b", a) or re.match(r"alter\s+(column\s+)?\S+\s+drop\s+not\s+null", a):
            continue  # relaxing: the old Java's writes still pass
        if re.match(r"set\s+schema\b", a):
            out.append(f"moves {table} to another schema: {action[:80]}")
        elif re.match(r"(enable|force)\s+row\s+level\s+security\b", a):
            out.append(f"turns on row level security for {table}: {action[:80]}")
        elif re.match(r"drop\s+(column\s+)?(?!constraint\b)", a):
            out.append(f"drops a column of {table}: {action[:80]}")
        elif re.match(r"alter\s+(column\s+)?\S+\s+(set\s+data\s+)?type\b", a):
            out.append(f"changes a column's type in {table}: {action[:80]}")
        elif re.match(r"alter\s+(column\s+)?\S+\s+set\s+not\s+null", a):
            out.append(f"makes a column of {table} NOT NULL: {action[:80]}")
        elif re.match(r"alter\s+(column\s+)?\S+\s+drop\s+default", a):
            out.append(f"drops a default in {table}: {action[:80]}")
        elif re.match(r"add\s+(column\s+)?(?!constraint\b|primary\b|unique\b|check\b|foreign\b|exclude\b)", a):
            if re.search(r"\bnot\s+null\b", a) and not re.search(r"\b(default|generated)\b", a):
                out.append(f"adds a NOT NULL column to {table} with no DEFAULT: {action[:80]}")
        elif re.match(r"add\s+(constraint\s+" + NAME + r"\s+)?(check|unique|foreign|primary|exclude)\b", a):
            cm = re.match(r"add\s+constraint\s+(" + NAME + r")", action, re.I)
            if table in created or (cm and norm(cm.group(1)) in dropped):
                continue
            out.append(f"adds a constraint to {table} that the old Java's writes may break: {action[:80]}")
    return out


def check(sql: str) -> tuple[list[str], list[str]]:
    """The findings, and the reasons of the hatches honoured."""
    sts = statements(sql)
    errors, honoured = [], []
    if any(CONTRACT.match(c) for st in sts for c in st.comments):
        errors.append("a `-- contract:` step: it removes what the old release's Java still uses")
    whole = " ".join(st.sql for st in sts)
    created = {norm(m.group(1)) for m in re.finditer(rf"\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?({NAME})", whole, re.I)}
    dropped = {norm(m.group(1)) for m in re.finditer(rf"\bdrop\s+constraint\s+(?:if\s+exists\s+)?({NAME})", whole, re.I)}
    for st in sts:
        found = problems(st, created, dropped)
        hatch = next((m.group(1).strip() for c in st.comments if (m := HATCH.match(c))), None)
        same = next((m.group(1).strip() for c in st.comments if (m := SAME_TYPE.match(c))), None)
        if found and hatch:
            honoured.append(f"{hatch} (for: {st.sql[:60]})")
        elif found and same and all(f.startswith(TYPE_CHANGE) for f in found):
            honoured.append(f"not a contraction: {same} (for: {st.sql[:60]})")
        else:
            errors.extend(found)
    return errors, honoured


def findings(sql: str) -> list[str]:
    return check(sql)[0]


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
    ("UPDATE x.t SET n = 'DROP TABLE y' WHERE n IS NULL;", 0),
    ("ALTER TABLE x.t ADD COLUMN at timestamptz NOT NULL GENERATED ALWAYS AS (now()) STORED;", 0),
    # quoted and qualified names
    ('ALTER TABLE "x"."t" DROP COLUMN n;', 1),
    ('ALTER TABLE x . "t" ALTER COLUMN n TYPE bigint;', 1),
    ('CREATE TABLE "x"."u" (n text); CREATE UNIQUE INDEX i ON x.u (n);', 0),
    # DDL out of sight
    ("DO $$ BEGIN EXECUTE 'alter table x.t drop column n'; END $$;", 1),
    ("DO $body$ BEGIN ALTER TABLE x.t DROP COLUMN n; END $body$;", 1),
    ("CREATE OR REPLACE FUNCTION x.f() RETURNS void LANGUAGE plpgsql AS $f$ BEGIN DROP TABLE x.t; END $f$;", 1),
    ("DO $$ BEGIN INSERT INTO x.t VALUES (1); END $$;", 0),
    ("CREATE FUNCTION x.g() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;", 0),
    ("DO $$ BEGIN DROP TABLE x.t; END $$; SELECT 'after';", 1),
    ("SELECT 1; DO $$ BEGIN PERFORM 1; END $$; ALTER TABLE x.t DROP COLUMN n;", 1),
    # more that breaks an old Java
    ("ALTER TABLE x.t SET SCHEMA y;", 1),
    ("DROP SEQUENCE x.s;", 1),
    ("DROP FUNCTION x.f();", 1),
    ("DROP PROCEDURE x.p();", 1),
    ("DROP EXTENSION citext;", 1),
    ("CREATE TRIGGER tr BEFORE INSERT ON x.t FOR EACH ROW EXECUTE FUNCTION x.f();", 1),
    ("CREATE TABLE x.u (n text); CREATE TRIGGER tr BEFORE INSERT ON x.u FOR EACH ROW EXECUTE FUNCTION x.f();", 0),
    ("ALTER TABLE x.t ENABLE ROW LEVEL SECURITY;", 1),
    ("REVOKE INSERT ON x.t FROM app;", 1),
    # not-a-contraction: type changes only
    ("-- not-a-contraction: same length, another collation\nALTER TABLE x.t ALTER COLUMN n TYPE text COLLATE \"C\";", 0),
    ("-- not-a-contraction: it says so\nALTER TABLE x.t DROP COLUMN n;", 1),
    ("-- not-a-contraction: it says so\nALTER TABLE x.t RENAME COLUMN a TO b;", 1),
    ("-- not-a-contraction: covers the next one only\nALTER TABLE x.t ALTER COLUMN n TYPE text;\nALTER TABLE x.u ALTER COLUMN n TYPE text;", 1),
    # the hatch covers the next statement only
    ("-- java-rollback-safe: nothing in Java maps x.t (Rust-only)\nDROP TABLE x.t;", 0),
    ("-- java-rollback-safe: x.t is Rust's\nDROP TABLE x.t;\nDROP TABLE x.u;", 1),
    ("-- java-rollback-safe: only the collation changes\nALTER TABLE x.t ALTER COLUMN n TYPE text COLLATE \"C\";\n"
     "-- java-rollback-safe: same\nALTER TABLE x.u ALTER COLUMN n TYPE text COLLATE \"C\";", 0),
]


def self_test() -> int:
    bad = 0
    for sql, want in CASES:
        got = findings(sql)
        if bool(got) != bool(want):
            print(f"FAIL: {sql!r}: {len(got)} finding(s), wanted {'some' if want else 'none'}: {got}")
            bad = 1
    honoured = check("-- java-rollback-safe: x.t is Rust's\nDROP TABLE x.t;")[1]
    if len(honoured) != 1 or not honoured[0].startswith("x.t is Rust's"):
        print(f"FAIL: the honoured hatch isn't reported: {honoured}")
        bad = 1
    print("self-test", "failed" if bad else f"ok ({len(CASES)} cases)")
    return bad


def main(argv: list[str]) -> int:
    if argv == ["--self-test"]:
        return self_test()
    fail = 0
    for path in argv:
        with open(path, encoding="utf-8") as f:
            errors, honoured = check(f.read())
        for why in honoured:
            print(f"::warning file={path}::java-rollback-safe: {why}")
        for why in errors:
            print(f"::error file={path}::Not expand-only while a rollback to Java is possible: {why}. "
                  "Split it (expand now, contract after .github/java-rollback-until), or say why it's safe on a "
                  "`-- java-rollback-safe: <why>` line just before that statement.")
            fail = 1
    return fail


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
