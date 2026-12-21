"""Shared, framework-free helpers for the sudoku-genai BFF (T-003).

Only what T-003 owns lives here: crypto primitives and configuration.
Route handlers, Supabase clients and auth flows arrive with T-010 and must
import these helpers rather than re-reading ``os.environ`` themselves.
"""
