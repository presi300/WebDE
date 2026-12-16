"""Waiting for things that take a while, instead of sleeping and hoping."""

import time


class Failed(AssertionError):
    """What a helper was waiting for, or needed, didn't happen."""


def until(condition, timeout, what):
    """Wait until condition() is true, and return what it gave.

    `what` finishes the sentence "timed out waiting for …". While a page is
    connected use Page.until instead: it keeps reading the socket.
    """
    end = time.time() + timeout
    while not (got := condition()):
        if time.time() >= end:
            raise Failed(f"timed out waiting for {what}")
        time.sleep(0.1)
    return got
