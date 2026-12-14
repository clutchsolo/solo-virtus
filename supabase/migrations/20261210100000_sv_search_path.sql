-- SOLO Virtus M3b (AUTH-14): pin the search path of the three constant helpers flagged by the hosted Security
-- Advisor (lint 0011 "function_search_path_mutable"). They return fixed numbers and resolve no names, so behaviour
-- is unchanged; this only clears the warning so real findings aren't hidden. Applied to the development project
-- through the SQL Editor with the same probe-tested, wrapped procedure as the M3a migrations (M3B_PLAN §1.3, A38).

alter function private.max_record_bytes() set search_path = '';
alter function private.max_request_bytes() set search_path = '';
alter function private.page_budget_bytes() set search_path = '';
