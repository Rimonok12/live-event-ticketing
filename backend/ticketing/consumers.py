"""WebSocket consumer for live seat updates with server-side auth & seq catch-up (D6)."""

from __future__ import annotations

import json

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncWebsocketConsumer

from .models import Event
from .services import get_seat_map_snapshot


class EventSeatConsumer(AsyncWebsocketConsumer):
    async def connect(self) -> None:
        self.event_id = int(self.scope["url_route"]["kwargs"]["event_id"])
        self.group_name = f"event_{self.event_id}_seats"

        exists = await self._event_exists(self.event_id)
        if not exists:
            await self.close(code=4404)
            return

        # Seat map is viewable by any customer or organizer; private booking details are never broadcast.
        await self.channel_layer.group_add(self.group_name, self.channel_name)
        await self.accept()

        seq = await self._current_seq(self.event_id)
        await self.send(
            text_data=json.dumps(
                {
                    "type": "connection.ready",
                    "event_id": self.event_id,
                    "seq": seq,
                }
            )
        )

    async def disconnect(self, close_code: int) -> None:
        if hasattr(self, "group_name"):
            await self.channel_layer.group_discard(self.group_name, self.channel_name)

    async def receive(self, text_data: str | None = None, bytes_data: bytes | None = None) -> None:
        if not text_data:
            return
        try:
            data = json.loads(text_data)
        except Exception:
            return
        if data.get("type") == "sync":
            since_seq = data.get("since_seq")
            user = self.scope.get("user")
            auth_user = user if (user is not None and user.is_authenticated) else None
            payload = await self._get_sync_payload(self.event_id, auth_user, since_seq)
            await self.send(text_data=json.dumps({"type": "seat.sync", **payload}))

    async def seat_update(self, event: dict) -> None:
        await self.send(text_data=json.dumps(event["payload"]))

    @database_sync_to_async
    def _event_exists(self, event_id: int) -> bool:
        return Event.objects.filter(id=event_id).exists()

    @database_sync_to_async
    def _current_seq(self, event_id: int) -> int:
        return Event.objects.values_list("seat_version", flat=True).get(id=event_id)

    @database_sync_to_async
    def _get_sync_payload(self, event_id: int, user, since_seq):
        ev = Event.objects.get(id=event_id)
        since_int = int(since_seq) if isinstance(since_seq, int) else None
        return get_seat_map_snapshot(ev, user=user, since_seq=since_int)
