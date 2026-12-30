"""What one unattended turn of Grok Build used, for agent-usage. Checked with 1.0.121."""
import json

class Reader:
    """Asks for events and prints the last message, without what it said between its steps."""
    def __init__(self, args, turn):
        self.turn = turn
        self.command = args[:1] + ['--output-format', 'streaming-json'] + args[1:]
        self.answer, self.done = '', False
    def line(self, text):
        try: event = json.loads(text)
        except ValueError: return
        kind = event.get('type')
        if kind == 'text': self.answer += event.get('data') or ''
        elif kind == 'tool_call': self.answer = ''
        elif kind == 'end':
            # These are the counts of this turn, also in a resumed session.
            for model, use in (event.get('modelUsage') or {}).items():
                self.turn.add(model, input=use.get('inputTokens'), cacheRead=use.get('cacheReadInputTokens'),
                    cacheWrite=use.get('cacheCreationInputTokens'), output=use.get('outputTokens'))
                self.done = True
    def end(self):
        if self.answer: print(self.answer, flush=True)
        return self.done
