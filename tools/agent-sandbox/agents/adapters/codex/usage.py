"""What one unattended turn of Codex used, for agent-usage. Checked with 0.180.0."""
import json, os, sys
from datetime import datetime
from pathlib import Path

class Reader:
    """Codex counts the whole session. Its session file says where this turn began."""
    def __init__(self, args, turn):
        self.turn = turn
        self.raw, self.command = '--json' in args, args[:]
        if not self.raw: self.command.insert(args.index('exec') + 1, '--json')
        self.thread = self.total = None
        self.answer, self.before, self.model = '', {}, ''
        for i, value in enumerate(args):
            if value.startswith('model='): self.model = value[6:].strip('"')
    def line(self, text):
        if self.raw: print(text, end='', flush=True)
        try: event = json.loads(text)
        except ValueError: return
        kind = event.get('type')
        if kind == 'thread.started':
            self.thread = event['thread_id']
            self.before, _ = self.counts()
        elif kind == 'turn.completed': self.total = event.get('usage')
        elif self.raw: return
        elif kind == 'item.completed' and event['item'].get('type') == 'agent_message': self.answer = event['item']['text']
        elif kind in ('error', 'turn.failed'):
            print('ERROR: ' + str(event.get('message') or (event.get('error') or {}).get('message')), file=sys.stderr, flush=True)
    def counts(self):
        total, limits = {}, []
        # A new session has its file only later, and an ephemeral one has none.
        home = Path(os.environ.get('CODEX_HOME') or Path.home() / '.codex')
        path = self.thread and next((home / 'sessions').rglob('*' + self.thread + '.jsonl'), None)
        if not path: return total, limits
        with path.open(encoding='utf8') as file:
            for text in file:
                if '"token_count"' not in text: continue
                try: item = json.loads(text)
                except ValueError: continue
                payload = item.get('payload') or {}
                if payload.get('type') != 'token_count': continue
                total = (payload.get('info') or {}).get('total_token_usage') or total
                if payload.get('rate_limits'): limits.append((item['timestamp'], payload['rate_limits']))
        return total, limits
    def end(self):
        if not self.raw and self.answer: print(self.answer, flush=True)
        saved, limits = self.counts()
        for stamp, limit in limits:
            at = int(datetime.fromisoformat(stamp.replace('Z', '+00:00')).timestamp() * 1000)
            if at < self.turn.note['started'] or limit.get('limit_id') not in (None, 'codex'): continue
            self.turn.reading(at, [{'minutes': window['window_minutes'], 'usedPercent': window['used_percent'], 'resetsAt': window['resets_at'] * 1000}
                for window in (limit.get('primary'), limit.get('secondary')) if window and window.get('window_minutes') and window.get('resets_at')])
        total = self.total or saved
        if not total: return False
        part = lambda key: total.get(key, 0) - (self.before.get(key, 0) if total.get('input_tokens', 0) >= self.before.get('input_tokens', 0) else 0)
        cached, written = part('cached_input_tokens'), part('cache_write_input_tokens')
        self.turn.add(self.model or 'unknown', input=max(0, part('input_tokens') - cached - written), cacheRead=cached, cacheWrite=written, output=part('output_tokens'))
        return bool(self.total)
