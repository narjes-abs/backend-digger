"""Guards: checks that keep unsafe text out of the index."""

from core.guards.injection_scan import RULES, Finding, scan_text

__all__ = ["RULES", "Finding", "scan_text"]
