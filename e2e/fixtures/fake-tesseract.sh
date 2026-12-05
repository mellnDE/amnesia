#!/bin/sh
# Stand-in for Tesseract in the end-to-end tests (2.30, D; TESSERACT_BIN in playwright.config.ts): lists two languages
# and "reads" every picture as the same text with a word no other spec searches for.
if [ "$1" = "--list-langs" ]; then printf 'List of available languages (2):\ndeu\neng\n'; exit 0; fi
cat > /dev/null
printf 'Quittung Bildtext2300\nSumme 12,50 Euro\n'
