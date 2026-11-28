#!/bin/sh
# The assistant needs a model key: without one it is turned off rather than failing on first use.
if [ -z "${AI_AGENT:-}" ]; then
  if [ -n "${GEMINI_API_KEY:-}" ]; then export AI_AGENT=omp; else export AI_AGENT=off; fi
fi
exec "$@"
