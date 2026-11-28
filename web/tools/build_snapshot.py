#!/usr/bin/env python3
"""Fetch XAUUSD bars for every timeframe plus the latest quote from biquote.io into snapshot.json (uses curl).

usage: build_snapshot.py OUT.json
"""

import json, sys, urllib.request, time, os, subprocess
TF = {'1m':'1m','5m':'5m','15m':'15m','30m':'30m','1H':'1h','4H':'4h','1D':'1d'}
def get(u): return json.loads(subprocess.check_output(['curl', '-s', '-m', '25', u]))
candles = {}
for k, iv in TF.items():
    bars = get(f'https://biquote.io/api/XAUUSD/ohlc?interval={iv}&limit=1000')['bars']
    candles[k] = [{x: b[x] for x in ('openTime','open','high','low','close','tickVolume','isOpen') if x in b} for b in bars]
q = get('https://biquote.io/api/XAUUSD')
snap = {'fetchedAt': int(time.time() * 1000), 'source': 'biquote.io XAUUSD', 'candles': candles,
        'quote': {k: q[k] for k in ('bid','ask','mid','high','low','dayDiffPercent','spread','timestamp','marketState') if k in q}}
json.dump(snap, open(sys.argv[1], 'w'), separators=(',', ':'))
print(os.path.getsize(sys.argv[1]), {k: len(v) for k, v in candles.items()}, snap['quote'])
