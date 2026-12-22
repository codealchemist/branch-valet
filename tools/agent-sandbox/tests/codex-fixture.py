import http.server,json
class Api(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b'{"models":[]}')
 def do_POST(self):
  self.rfile.read(int(self.headers.get('Content-Length') or 0))
  self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
  events=[{'type':'response.created','response':{'id':'resp_1'}},{'type':'response.output_item.done','item':{'type':'message','id':'m1','role':'assistant','content':[{'type':'output_text','text':'ok'}]}},{'type':'response.completed','response':{'id':'resp_1','status':'completed','output':[]}}]
  for event in events:self.wfile.write(('event: '+event['type']+'\ndata: '+json.dumps(event)+'\n\n').encode())
http.server.HTTPServer(('127.0.0.1',8891),Api).serve_forever()
