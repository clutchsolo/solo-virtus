-- SOLO Virtus M3b (AUTH-14, A38): redefine private.is_trimmed with ASCII-only escapes.
--
-- The M3a definition spelled JavaScript's trim() whitespace as literal Unicode characters (no-break space, the
-- U+2000 range, line/paragraph separators, BOM, ...). Copying a file through a browser into the hosted SQL Editor
-- is not byte-faithful for such characters: the hosted copy came out different (schema fingerprint, 2026-12-10).
-- The same character class is written here with regex escapes (\uXXXX), which are plain ASCII and survive any
-- copy-paste. Behaviour is unchanged; the parity test compares it with JavaScript for every code point up to
-- U+3100 plus U+FEFF. CREATE OR REPLACE keeps the owner and privileges.
create or replace function private.is_trimmed(s text) returns boolean
language sql immutable strict parallel safe set search_path = '' as $$
  select s !~ '^[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]'
     and s !~ '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]$'
$$;
