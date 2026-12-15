import QtQuick
import Quickshell.Io
import qs.Common
import qs.Modules.Plugins

PluginComponent {
    id: root

    property bool receivedUpdate: false
    property bool recording: false

    function publish(state) {
        recording = state === "recording";
        pluginService.setGlobalVar(pluginId, "recording", recording);
    }

    Component.onCompleted: {
        Proc.runCommand("screenRecord.status", ["screen-record", "status"], (stdout, exitCode) => {
            // A push during startup is newer than the status snapshot.
            if (!root.receivedUpdate && exitCode === 0)
                root.publish(stdout.trim());
        });
    }

    IpcHandler {
        target: "screen-record"

        function setState(state: string): string {
            if (state !== "recording" && state !== "idle")
                return "Invalid state";
            root.receivedUpdate = true;
            root.publish(state);
            return state;
        }

        function status(): string {
            return root.recording ? "recording" : "idle";
        }
    }
}
