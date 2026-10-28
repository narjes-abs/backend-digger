"""Generate the two sample PDFs. Run from backend/: uv run python ../data/raw/sample/_make_pdfs.py"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "backend" / "tests" / "fixtures" / "ingest"))
from make_pdfs import write_pdf  # noqa: E402

HERE = Path(__file__).parent

write_pdf(HERE / "payments-runbook.pdf", [
    "Acme Shop - Payments runbook\n\nIncident owner: Payments team.\nIf payments fail for all customers, check the provider status first.\n"
    "Then check GET /v2/payments/{paymentId} for the failure reason.",
    "Saved cards: a deleted card id returns 404 payment_method_not_found at checkout.\n"
    "Mobile apps must then ask the customer to pick another card.",
])
write_pdf(HERE / "mobile-app-release-notes.pdf", [
    "Acme Shop mobile app 4.2 - release notes\n\nOwner: Storefront-Mobile.\n"
    "New: saved cards can be chosen at checkout.\nNew: 3-D Secure screen when status is requires_action.\n"
    "Changed: order list loads 20 orders per page with the cursor parameter.\n"
    "Removed: calls to the deprecated GET /v1/users/{id}; the app uses GET /v2/customers/{customerId}.",
])
