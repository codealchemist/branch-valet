"""What one unattended turn of Pi used, for agent-usage. Checked with 1.12.0."""
import json

class Reader:
    """Asks for events and prints the last message, without what it said between its steps."""
    def __init__(self, args, turn):
        self.turn = turn
        self.command = args[:1] + ['--mode', 'json'] + args[1:]
        self.answer, self.model, self.done = '', '', False
    def line(self, text):
        try: event = json.loads(text)
        except ValueError: return
        message = event.get('message') or {}
        if event.get('type') == 'message_end' and message.get('role') == 'assistant':
            parts = message.get('content')
            if isinstance(parts, list):
                self.answer = ''.join(part.get('text') or '' for part in parts if part.get('type') == 'text')
            elif isinstance(parts, str): self.answer = parts
            used = message.get('usage') or {}
            model = message.get('model') or self.model or 'ollama'
            self.model = model
            self.turn.add(model, input=used.get('input'), cacheRead=used.get('cacheRead'),
                cacheWrite=used.get('cacheWrite'), output=used.get('output'))
            self.done = True
        elif event.get('type') in ('tool_execution_start', 'tool_call'):
            self.answer = ''
    def end(self):
        if self.answer: print(self.answer, flush=True)
        return self.done
