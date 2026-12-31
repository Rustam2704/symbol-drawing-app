"""The desktop's own file dialog through org.freedesktop.portal.FileChooser."""

import os
from uuid import uuid4

from server_library import IMAGE_EXTENSIONS, LIBRARY_EXTENSIONS

PORTAL_NAME = "org.freedesktop.portal.Desktop"
PORTAL_PATH = "/org/freedesktop/portal/desktop"
RESPONSE_OK = 0
RESPONSE_CANCELLED = 1

_BY_PATTERN = 0


class DialogAbandoned(Exception):
    """The page that opened the dialog has gone; there is nobody to answer."""


def _patterns(extensions):
    # The portal compares patterns with regard to case: ".png" becomes "*.[pP][nN][gG]".
    return [
        (
            _BY_PATTERN,
            "*" + "".join(f"[{c}{c.upper()}]" if c.isalpha() else c for c in extension),
        )
        for extension in sorted(extensions)
    ]


# What the dialog of any system offers, the first one at once. By extension, not by type: a type
# covers names the pad does not open, such as ".jfif".
FILE_KINDS = (
    ("Images and PDF", LIBRARY_EXTENSIONS),
    ("Images", IMAGE_EXTENSIONS),
    ("PDF", LIBRARY_EXTENSIONS - IMAGE_EXTENSIONS),
)
_FILTERS = [(label, _patterns(extensions)) for label, extensions in FILE_KINDS]


def _watch_client(GLib, client, on_gone):
    """Return an event source that calls on_gone when the other end of the socket closes."""

    class ClientWatch(GLib.Source):
        def __init__(self):
            super().__init__()
            self.poll = GLib.PollFD(
                client.fileno(), GLib.IOCondition.IN | GLib.IOCondition.HUP | GLib.IOCondition.ERR
            )
            self.add_poll(self.poll)

        def prepare(self):
            return False, -1

        def check(self):
            return bool(self.poll.revents)

        def dispatch(self, callback, args):
            return callback(*args)

    def on_event():
        try:
            # The request has been read already; whatever else arrives has no meaning here.
            if client.recv(4096):
                return True
        except OSError:
            # A connection that was reset is gone just like a closed one.
            pass
        on_gone()
        return False

    source = ClientWatch()
    source.set_callback(on_event)
    return source


def choose_path(*, title, initial_dir, directory=False, client=None):
    """Show the dialog and return the chosen path, or "" when the user cancels.

    The dialog belongs to the request that opened it: when the socket "client" is closed by
    the page, the dialog is closed as well and DialogAbandoned is raised.
    """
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

    def on_client_gone():
        outcome["abandoned"] = True
        loop.quit()

    def close_dialog():
        try:
            bus.call_sync(
                PORTAL_NAME,
                request_path,
                "org.freedesktop.portal.Request",
                "Close",
                None,
                None,
                Gio.DBusCallFlags.NONE,
                -1,
                None,
            )
        except GLib.Error as error:
            # The user may have closed the dialog in the same moment; that answer is
            # delivered before the refusal and only waits to be taken.
            while context.iteration(False):
                pass
            if "code" not in outcome:
                raise DialogAbandoned(
                    f"The page has gone, and its file dialog could not be closed: {error.message}"
                ) from error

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
    client_watch = None
    try:
        if client is not None:
            client_watch = _watch_client(GLib, client, on_client_gone)
            client_watch.attach(context)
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
        if "abandoned" in outcome:
            if "code" not in outcome:
                close_dialog()
            raise DialogAbandoned("The page that opened the file dialog has gone.")
    except GLib.Error as error:
        raise RuntimeError(f"The system file dialog did not open: {error.message}") from error
    finally:
        if client_watch is not None:
            client_watch.destroy()
        if watch is not None:
            Gio.bus_unwatch_name(watch)
        bus.signal_unsubscribe(subscription)
        # What was taken away above is released by the context it lived in, on its next turn.
        # Without that turn the context stays, and its descriptor with it, as long as the server runs.
        while context.iteration(False):
            pass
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
