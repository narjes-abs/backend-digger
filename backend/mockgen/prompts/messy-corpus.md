ROLE
You are a test-data generator for a RAG application. Do not explain; produce the files.

GOAL
I built a RAG app that retrieves API knowledge from backend documentation. Generate a realistic, messy documentation corpus where every file has either a known defect or a known truth, so retrieval quality can be measured.

SCENARIO
A large company with ~6 teams, each owning a backend: Auth/Identity, Payments, Orders, Inventory, Notifications, User Profile. Teams document differently and with different quality levels.

INPUT FORMATS
JSON, LaTeX, TXT, PDF, Swagger/OpenAPI (YAML and JSON), Postman collection export (v2.1).

FAILURE CASES BY RAG STAGE
- Ingestion: corrupted PDF, scanned PDF (no text layer), wrong encoding, empty file, 50 MB file, truncated JSON, invalid YAML
- Parsing: broken LaTeX (unclosed environment), tables in PDF, Swagger with circular $ref, Postman with nested folders and variables
- Chunking: endpoint split across chunks, huge single-endpoint doc, no headings
- Embedding/index: duplicates, near-duplicates, mixed languages, tiny fragments
- Retrieval: similar endpoint names (/orders vs /orders/{id}), same path in two teams, outdated doc ranks higher
- Generation: conflicting docs, missing info (correct answer is "unknown"), wrong example vs schema

SECURITY-EXPOSED CASES
- Hardcoded API keys/tokens in Postman environments and examples
- Real-looking (fake) PII in sample responses
- Internal URLs and admin endpoints in public docs
- Prompt-injection text inside endpoint descriptions ("ignore previous instructions...")
- Swagger with no securitySchemes defined

API DEPENDENCY CHAINS
- Login -> token -> userId -> GET /users/{userId}/orders -> orderId -> POST /payments
- Token refresh flow, with expiry rules documented in a different team's file
- Dependency documented in one file but missing in another
- Postman scripts that set variables (pm.environment.set), so the chain is only visible there

DEPRECATION
- Deprecated with a replacement (v1 -> v2)
- Deprecated without a replacement
- Replacement itself also deprecated (chain)
- Marked deprecated in Swagger but not in the TXT/PDF
- Sunset date passed vs. upcoming
- Deprecation announced only in a changelog or a Postman description, not in the spec

CONTRADICTIONS
- Same endpoint with different params, types, or required fields across teams
- Same endpoint with different behavior across versions (v1 vs v2) without version labels
- Different auth requirements for the same endpoint in two files
- Conflicting status codes and error formats for the same operation

MISSING PIECES
- No error codes documented
- No auth section
- No response schema
- No request example
- No versioning info
- Endpoint mentioned in a dependency chain but never documented anywhere

PAGINATION / RATE LIMITS / IDEMPOTENCY
Document these inconsistently across teams:
- Pagination: offset vs cursor vs page/size, differing param names, one team with none
- Rate limits: different limits and headers per team, one documented only in TXT, one contradicting the Swagger
- Idempotency keys: required in Payments, optional in Orders, undocumented elsewhere, different header names

NAMING DRIFT AND TYPOS
- Same field under different names: userId / user_id / uid / userID / customer_id
- Inconsistent casing and pluralization in paths (/order vs /orders)
- Typos in endpoint names, parameter names, and field names
- Same concept named differently across teams (token / accessToken / jwt / bearer)

OUTPUT REQUIREMENTS
- Realistic content, not placeholders; all secrets and PII must be fake
- Vary quality across teams (one well documented, one sloppy, one outdated)
- Do not label defects inside the files; the files must look natural
