"""What one unattended turn of Claude Code used, for agent-usage. Checked with 2.1.358."""
import json

class Reader:
    """Asks for events and prints the answer in the format that was asked for."""
    def __init__(self, args, turn):
        self.turn = turn
        at = args.index('--output-format') if '--output-format' in args else None
        self.json = at is not None and args[at + 1] == 'json'
        self.command = (args[:at] + args[at + 2:] if at is not None else args)[:]
        self.command[1:1] = ['--output-format', 'stream-json', '--verbose']
        self.steps, self.done = {}, False
    def line(self, text):
        event = json.loads(text)
        kind = event.get('type')
        if kind == 'result':
            answer = text.strip() if self.json else event.get('result') or '\n'.join(map(str, event.get('errors') or []))
            if answer: print(answer, flush=True)
            self.used(event)
        elif kind == 'assistant':
            message = event['message']
            self.steps[message['id']] = (message.get('model'), message.get('usage') or {})
        elif kind == 'rate_limit_event':
            windows = event['rate_limit_info'].get('unifiedWindows') or {}
            self.turn.reading(self.turn.now(), [{'minutes': minutes, 'usedPercent': round(windows[name]['utilization'] * 100, 1), 'resetsAt': windows[name]['resetsAt'] * 1000}
                for name, minutes in (('five_hour', 300), ('seven_day', 10080)) if name in windows])
    def used(self, event):
        # The totals of a resumed session include its earlier turns.
        for model, use in (event.get('model_usage_since_last_result') or {}).items():
            self.turn.add(model, input=use.get('inputTokens'), cacheRead=use.get('cacheReadInputTokens'), cacheWrite=use.get('cacheCreationInputTokens'),
                output=use.get('outputTokens'), usd=use.get('costUSD'))
            self.done = True
    def end(self):
        if self.done: return True
        # Without a result there is no count of what it wrote.
        for model, use in self.steps.values():
            if model != '<synthetic>':
                self.turn.add(model, input=use.get('input_tokens'), cacheRead=use.get('cache_read_input_tokens'), cacheWrite=use.get('cache_creation_input_tokens'))
        return False
