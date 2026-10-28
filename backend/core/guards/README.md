Input validation, prompt-injection checks, domain limits, error mapping.

Logging: every check writes one line to `guards.log` (INFO when passed, WARN when blocked or flagged): `question passed|blocked ...` for chat and assistant questions, `chunk checked ... result=pass|flagged` for each ingest chunk (run_id, file, chunk, rules, ms).
