"""The desktop's own file dialog through org.freedesktop.portal.FileChooser."""

import os
from uuid import uuid4

PORTAL_NAME = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"
RESPONSE_OK = 0
RESPONSE_CANCELLED = 1

_BY_MIME = 1
_IMAGE_TYPES = (
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/vnd.microsoft.icon",
    "image/avif",
    "image/gif",
    "image/svg+xml",
)
_FILTERS = [
    ("Images and PDF", [(_BY_MIME, mime) for mime in (*_IMAGE_TYPES, "application/pdf")]),
    ("Images", [(_BY_MIME, mime) for mime in _IMAGE_TYPES]),
    ("PDF", [(_BY_MIME, "application/pdf")]),
]


def choose_path(*, title, initial_dir, directory=False):
    """Show the dialog and return the chosen path, or "" when the user cancels."""
    try:
        from gi.repository import Gio, GLib
    except ImportError as error:
        raise RuntimeError(
            "The file dialog needs the system package python-gobject. "
            "The folder path can still be typed into the field above the list."
        ) from error

    token = f"symbolpad{uuid4().hex}"
    options = {
        "handle_token": GLib.Variant("s", token),
        "directory": GLib.Variant("b", directory),
        "current_folder": GLib.Variant.new_bytestring(os.fsencode(str(initial_dir))),
    }
    if not directory:
        options["filters"] = GLib.Variant("a(sa(us))", _FILTERS)
        options["current_filter"] = GLib.Variant("(sa(us))", _FILTERS[0])

    try:
        bus = Gio.bus_get_sync(Gio.BusType.SESSION)
    except GLib.Error as error:
        raise RuntimeError(f"There is no desktop session to show a dialog in: {error.message}") from error
    sender = bus.get_unique_name()[1:].replace(".", "_")
    request_path = f"{PORTAL_PATH}/request/{sender}/{token}"

    # The answer is delivered to the main context of the thread that subscribes to it,
    # so the request thread gets one of its own for the time of the dialog.
    context = GLib.MainContext.new()
    context.push_thread_default()
    loop = GLib.MainLoop.new(context, False)
    outcome = {}

    def on_response(_bus, _sender, _path, _interface, _signal, parameters):
        outcome["code"], outcome["results"] = parameters.unpack()
        loop.quit()

    def on_portal_gone(_bus, _name):
        loop.quit()

    subscription = bus.signal_subscribe(
        PORTAL_NAME,
        "org.freedesktop.portal.Request",
        "Response",
        request_path,
        None,
        Gio.DBusSignalFlags.NONE,
        on_response,
    )
    watch = None
    try:
        bus.call_sync(
            PORTAL_NAME,
            PORTAL_PATH,
            "org.freedesktop.portal.FileChooser",
            "OpenFile",
            GLib.Variant("(ssa{sv})", ("", title, options)),
            GLib.VariantType("(o)"),
            Gio.DBusCallFlags.NONE,
            -1,
            None,
        )
        # Without this a portal that crashes would leave the page waiting for ever.
        watch = Gio.bus_watch_name_on_connection(
            bus, PORTAL_NAME, Gio.BusNameWatcherFlags.NONE, None, on_portal_gone
        )
        loop.run()
    except GLib.Error as error:
        raise RuntimeError(f"The system file dialog did not open: {error.message}") from error
    finally:
        if watch is not None:
            Gio.bus_unwatch_name(watch)
        bus.signal_unsubscribe(subscription)
        context.pop_thread_default()

    if "code" not in outcome:
        raise RuntimeError("The system file dialog closed unexpectedly.")
    if outcome["code"] == RESPONSE_CANCELLED:
        return ""
    if outcome["code"] != RESPONSE_OK or not outcome["results"].get("uris"):
        raise RuntimeError("The system file dialog could not be shown.")
    path = Gio.File.new_for_uri(outcome["results"]["uris"][0]).get_path()
    if not path:
        raise RuntimeError("Only files on this computer can be opened.")
    return path
