import importlib.util
from pathlib import Path
import secrets
import unittest

from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.testclient import TestClient

path = Path(__file__).resolve().parents[1] / "deploy/full-app/worker.py"
spec = importlib.util.spec_from_file_location("care_worker", path)
worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)


async def request_info(request):
    return JSONResponse({"write":request.scope["care.private_reader"], "scheme":request.scope["scheme"],
                         "private_header": any(k in request.headers for k in
                         ("authorization", "x-care-reader-gateway", "x-care-local-writing"))})


async def socket_info(socket):
    await socket.accept()
    await socket.send_json(socket.scope["care.private_reader"])
    await socket.close()


class WorkerBoundaryTests(unittest.TestCase):
    def setUp(self):
        app = Starlette(routes=[Route("/", request_info, methods=["GET", "POST"]), WebSocketRoute("/socket", socket_info)])
        self.ticket = secrets.token_hex(32)
        self.host = "reader.example.org"
        self.origin = "https://" + self.host
        self.app = worker.PrivateWorkspace(app, self.host, self.ticket)
        self.client = TestClient(self.app, base_url=self.origin, client=("127.0.0.1", 3333))
        self.headers = {"x-care-reader-gateway":self.ticket, "Origin":self.origin}

    def test_only_the_dedicated_gateway_enters_with_a_same_origin_write(self):
        self.assertEqual(self.client.get("/").status_code, 403)
        self.assertEqual(self.client.get("/", headers={**self.headers,"Host":"another.example.org"}).status_code, 403)
        distant = TestClient(self.app, base_url=self.origin, client=("192.0.2.10", 5544))
        self.assertEqual(distant.get("/", headers=self.headers).status_code, 403)
        self.assertEqual(self.client.post("/", headers={"x-care-reader-gateway":self.ticket}).status_code, 403)
        self.assertEqual(self.client.post("/", headers={**self.headers,"origin":"https://other.example.org"}).status_code, 403)
        result = self.client.post("/", headers={**self.headers,"authorization":"Basic test","x-care-local-writing":"client-input"})
        self.assertEqual(result.json(), {"write":True,"scheme":"https","private_header":False})

    def test_websockets_use_the_same_boundary(self):
        from starlette.websockets import WebSocketDisconnect
        with self.assertRaises(WebSocketDisconnect):
            with self.client.websocket_connect("wss://" + self.host + "/socket", headers={"x-care-reader-gateway":self.ticket}):
                pass
        with self.client.websocket_connect("wss://" + self.host + "/socket", headers=self.headers) as socket:
            self.assertTrue(socket.receive_json())
