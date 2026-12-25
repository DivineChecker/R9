"""The database client binds to one event loop, so every test file shares it."""
import asyncio

_loop = asyncio.new_event_loop()
asyncio.run = _loop.run_until_complete
