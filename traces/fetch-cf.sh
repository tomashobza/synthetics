#!/bin/sh
# usage: fetch-cf.sh <project> <instanceId...>
p=$1; shift
for id in "$@"; do
  f=data/cf-$id.json
  [ -s $f ] || (cd ../cf-ci/$p && CLOUDFLARE_ACCOUNT_ID=8c27781009621cb0d142d841bd33a911 npx wrangler workflows instances describe synth-$p-ci $id --json 2>/dev/null) > $f
  python3 -c "
import json,sys
from datetime import datetime
t=lambda s: datetime.fromisoformat(s.replace('Z','+00:00')).timestamp()
d=json.load(open('$f'))
fin=[s for s in d['steps'] if s['name'].startswith('finish cf/summary')]
print('$p', '$id'[:11], d['params'].get('sha','')[:7], d['queued'], round(t(fin[0]['end'])-t(d['queued']),1) if fin else 'nofinish', d['status'])"
done
