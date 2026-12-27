#!/usr/bin/env bash
set -euo pipefail

helper=$(realpath "$(dirname "$0")/../../dot_scripts/executable_poe2-helper")
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export HOME="$fixture" XDG_RUNTIME_DIR="$fixture" GAME_DISPLAY=:test POE2_OPENCODE_SESSION=test
export PATH="$HOME/bin:$PATH"
mkdir -p "$HOME/bin" "$HOME/Wiki/games/poe2" "$HOME/.local/share/mise/shims"
touch "$HOME/.profile.local"
items="$HOME/poe2-helper/items.txt"
export clipboard=$'Item Class: Rings\nRarity: Rare\nTest Ring'

cat >"$HOME/bin/xclip" <<'EOF'
#!/usr/bin/env bash
if [[ $* == *-out ]]; then
    printf '%s\r\n' "${clipboard//$'\n'/$'\r\n'}"
fi
EOF
cat >"$HOME/bin/poe2-classifier" <<'EOF'
#!/usr/bin/env bash
[[ $* == --json ]] || exit 1
cat >> "$HOME/classified"
printf '%s\n' "$classifier_result"
exit "$classifier_status"
EOF
cat >"$HOME/.local/share/mise/shims/opencode" <<'EOF'
#!/usr/bin/env bash
[[ $3 == /api/session/test/prompt ]] || exit 1
printf '%s\n' "$5" >> "$HOME/sent"
echo '{"data":{"sessionID":"test"}}'
EOF
chmod +x "$HOME/bin/"* "$HOME/.local/share/mise/shims/opencode"
xdotool() { :; }
notify-send() { printf '%s\n' "${!#}" >"$HOME/notification"; }
export -f xdotool notify-send
export classifier_result classifier_status=0

classifier_result='[{"action":"REVIEW","name":"Test Ring","reasons":["Check it"]}]'
bash "$helper" --copy-item --append
[[ $(<"$HOME/classified") == "$clipboard" && $(<"$items") == "$clipboard" && ! -e $HOME/sent ]]
cp "$items" "$HOME/original"

check_local() {
	rm -f "$HOME/notification"
	bash "$helper" --copy-item "$@"
	[[ $(<"$HOME/notification") == "$action: Test Ring"$'\nFirst reason\nSecond reason' ]]
	[[ ! -e $HOME/sent ]]
	cmp "$items" "$HOME/original"
}

for action in DISENCHANT VENDOR SALVAGE; do
	classifier_result='[{"name":"Test Ring","action":"'"$action"'","reasons":["First reason","Second reason"]}]'
	check_local --prompt "Check this"
	check_local --append
	POE2_OPENCODE_SESSION='' check_local
done

# Sending an existing collection must not classify it again.
rm "$HOME/classified"
bash "$helper" --send
[[ ! -e $items && ! -e $HOME/classified ]]
[[ $(jq -r .text "$HOME/sent") == "List of the items I collected."$'\n\n'"$clipboard" ]]
rm "$HOME/sent"

check_review() {
	bash "$helper" --copy-item --append
	[[ $(<"$items") == "$clipboard" && ! -e $HOME/sent ]]
	rm "$items"
	bash "$helper" --copy-item "$@"
	[[ $(jq -r .text "$HOME/sent") == "${2:-Here is the item.}"$'\n\n'"$clipboard" ]]
	rm "$HOME/sent"
}

local_result='{"action":"VENDOR","name":"Test Ring","reasons":["Discard"]}'
for classifier_result in \
	'[{"action":"REVIEW"}]' 'invalid' '[]' '[{"action":"UNKNOWN"}]' \
	'[{"action":"SALVAGE","reasons":["Missing name"]}]' \
	'[{"action":"VENDOR","name":"Test Ring","reasons":[1]}]' \
	"[$local_result,$local_result]"; do
	check_review --prompt "Check this"
done

# A failed command takes precedence over any verdict it printed.
classifier_result="[$local_result]"
classifier_status=1
check_review
