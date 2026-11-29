#!/usr/bin/env python3
"""Build the Claude-artifact copy of the page from src/xau-live.html.

The repository file is a full HTML document. The Claude artifact viewer wraps the page in its own
<!doctype><html><head><body> skeleton, so only the part between the ARTIFACT-START/END markers is
published. The "Open live chart" link points at the Cloudflare site, which is redeployed on every
push, so it needs no pinning. Optionally write test.html, a full document for local browser tests.

usage: build_artifact.py SRC OUTDIR [--test-page]
"""
import sys, os

src, out = sys.argv[1], sys.argv[2]
if '--pin' in sys.argv: sys.exit('--pin is gone: the live link is the Cloudflare site, always current')
s = open(src, encoding='utf-8').read()
a = s.index('<!--ARTIFACT-START-->') + len('<!--ARTIFACT-START-->')
b = s.index('<!--ARTIFACT-END-->')
body = s[a:b].replace('</head>\n<body>\n', '', 1)
assert '</head>' not in body and '<body>' not in body
os.makedirs(out, exist_ok=True)
open(os.path.join(out, 'index.html'), 'w', encoding='utf-8').write(body.strip() + '\n')
if '--test-page' in sys.argv:
    open(os.path.join(out, 'test.html'), 'w', encoding='utf-8').write(
        '<!doctype html><html><head><meta charset=utf8><meta name=viewport content="width=device-width,initial-scale=1,viewport-fit=cover">'
        '<style>[hidden]{display:none!important}</style></head><body>' + body + '</body></html>')
print('wrote', os.path.join(out, 'index.html'))
