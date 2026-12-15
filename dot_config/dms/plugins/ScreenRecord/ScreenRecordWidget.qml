import QtQuick
import Quickshell
import qs.Common
import qs.Modules.Plugins
import qs.Widgets

PluginComponent {
    id: root

    layerNamespacePlugin: "screen-record"
    pillClickAction: () => Quickshell.execDetached(["screen-record", "stop"])

    PluginGlobalVar {
        id: recording
        varName: "recording"
        defaultValue: false
        onValueChanged: root.setVisibilityOverride(value)
    }

    Component.onCompleted: setVisibilityOverride(recording.value)

    horizontalBarPill: Component {
        DankIcon {
            name: "radio_button_checked"
            size: root.iconSize
            color: Theme.error
        }
    }
    verticalBarPill: horizontalBarPill
}
