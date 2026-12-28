#!/usr/bin/env bash
set -euo pipefail

root=$(realpath "$(dirname "$0")/../..")
helper="$root/dot_scripts/executable_poe2-helper"
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export HOME="$fixture" XDG_RUNTIME_DIR="$fixture" GAME_DISPLAY=:test POE2_OPENCODE_SESSION=test
export PATH="$HOME/bin:$PATH"
unset POE2_CHARACTER_PROFILE
export expected_profile=
mkdir -p "$HOME/bin" "$HOME/.config" "$HOME/Wiki/games/poe2" "$HOME/.local/share/mise/shims"
items="$HOME/poe2-helper/items.jsonl"
legacy_items="$HOME/poe2-helper/items.txt"
export clipboard=$'Item Class: Rings\nRarity: Rare\nTest Ring'

cat >"$HOME/bin/xclip" <<'EOF'
#!/usr/bin/env bash
if [[ $* == *-out ]]; then
    printf '%s\r\n' "${clipboard//$'\n'/$'\r\n'}"
fi
EOF
cat >"$HOME/bin/poe2-classifier" <<'EOF'
#!/usr/bin/env bash
[[ $1 == --json ]] || exit 1
if [[ -n $expected_profile ]]; then
    [[ $# == 3 && $2 == --profile && $3 == "$expected_profile" ]] || exit 1
else
    [[ $# == 1 ]] || exit 1
fi
cat >> "$HOME/classified"
if [[ -n ${classifier_stderr:-} ]]; then
    printf '%s\n' "$classifier_stderr" >&2
fi
printf '%s\n' "$classifier_result"
exit "$classifier_status"
EOF
cat >"$HOME/.local/share/mise/shims/opencode" <<'EOF'
#!/usr/bin/env bash
[[ $3 == /api/session/test/prompt ]] || exit 1
printf '%s\n' "$5" >> "$HOME/sent"
[[ ${delivery_failed:-no} == no ]] || exit 1
echo '{"data":{"sessionID":"test"}}'
EOF
chmod +x "$HOME/bin/"* "$HOME/.local/share/mise/shims/opencode"
xdotool() { :; }
timeout() {
	# Use the fixture even when the helper finds the local release build.
	command timeout "$1" "$HOME/bin/${2##*/}" "${@:3}"
}
mktemp() {
	if [[ -n ${overlay_warning:-} ]]; then
		printf '%s\n' "$overlay_warning" >&2
		[[ ! -v LD_PRELOAD ]] || return 1
	fi
	command mktemp "$@"
}
notify-send() {
	local icon='' duration=default
	if [[ $1 == -t ]]; then
		duration=$2
		shift 2
	fi
	printf '%s\n' "$duration" >"$HOME/duration"
	if [[ $1 == --app-icon ]]; then
		icon=$2
		shift 2
	fi
	if [[ $1 == -- ]]; then shift; fi
	printf '%s' "$icon" >"$HOME/icon"
	printf '%s\n' "$1" >"$HOME/title"
	printf '%s\n' "$2" >"$HOME/notification"
}
export -f xdotool timeout mktemp notify-send
export classifier_result classifier_status=0

check_header() {
	local icon="Icons/custom/poe2-${1,,}.svg" duration=10000
	if [[ $1 == REVIEW ]]; then duration=default; fi
	[[ $(<"$HOME/title") == "$1 · PoE 2" ]]
	[[ $(<"$HOME/icon") == "$HOME/$icon" && -s $root/$icon ]]
	[[ $(<"$HOME/duration") == "$duration" ]]
}

review='[{"id":"01ARZ3NDEKTSV4RRFFQ69G5FAV","action":"REVIEW","name":"Test Ring","rule":"protected.incomplete","reasons":["Incomplete or unrecognised item data"]}]'
review_meta=$(jq -c '.[0] | del(.name)' <<<"$review")
review_text="Classifier: $review_meta"$'\n'"$clipboard"
classifier_result=$review
bash "$helper" --copy-item --append
[[ $(<"$HOME/classified") == "$clipboard" && ! -e $HOME/sent ]]
jq -es --arg text "$clipboard" --argjson review "$review" '. == [$review[0] + {text: $text}]' "$items" >/dev/null
check_header REVIEW
[[ $(<"$HOME/notification") == $'Test Ring\nIncomplete or unrecognised item data\nItems queued for AI: 1' ]]
cp "$items" "$HOME/original"

# Reclassify a repeated copy, but keep the ID of the first tracked review.
classifier_result=$(jq -c '.[0].id = "01ARZ3NDEKTSV4RRFFQ69G5FAW"' <<<"$review") bash "$helper" --copy-item --append
[[ $(<"$HOME/classified") == "$clipboard"$'\n'"$clipboard" ]]
check_header REVIEW
[[ $(<"$HOME/notification") == *'Already queued. Total items: 1' && ! -e $HOME/sent ]]
cmp "$items" "$HOME/original"

check_local() {
	rm -f "$HOME/notification"
	bash "$helper" --copy-item "$@"
	check_header "$action"
	[[ $(<"$HOME/notification") == $'Test Ring\nFirst reason\nSecond reason' ]]
	[[ ! -e $HOME/sent ]]
	cmp "$items" "$HOME/original"
}

for action in DISENCHANT VENDOR SALVAGE; do
	classifier_result='[{"name":"Test Ring","action":"'"$action"'","rule":"test.local","reasons":["First reason","Second reason"]}]'
	check_local --prompt "Check this"
	classifier_stderr="Harmless warning" check_local --append
	POE2_OPENCODE_SESSION='' check_local
done

# Sending an existing collection must not classify it again.
rm "$HOME/classified"
bash "$helper" --send
[[ ! -e $items && ! -e $HOME/classified ]]
[[ $(<"$HOME/title") == "PoE 2 · OpenCode" && ! -s $HOME/icon ]]
[[ $(<"$HOME/duration") == 3000 ]]
[[ $(jq -r .text "$HOME/sent") == "List of the items I collected."$'\n\n'"$review_text" ]]
rm "$HOME/sent"

# The same name can have different stats, including text after a blank line.
classifier_result=$review
variant=$clipboard$'\n\n+5 to Dexterity'
clipboard=$variant bash "$helper" --copy-item --append
bash "$helper" --copy-item --append
jq -es --arg first "$variant" --arg second "$clipboard" 'map(.text) == [$first, $second]' "$items" >/dev/null
cp "$items" "$HOME/pair"
clipboard=$variant bash "$helper" --copy-item --append
check_header REVIEW
[[ $(<"$HOME/notification") == *'Already queued. Total items: 2' ]]
classifier_status=1 bash "$helper" --copy-item --append
check_header ERROR
[[ $(<"$HOME/notification") == *'Already queued. Total items: 2' && ! -e $HOME/sent ]]
cmp "$items" "$HOME/pair"
bash "$helper" --clear
bash "$helper" --copy-item --append
cmp "$items" "$HOME/original"
bash "$helper" --clear

# An unsaved or invalid ID cannot be used for feedback. A retry upgrades the row.
classifier_stderr='Could not save classifier history: test' bash "$helper" --copy-item --append
jq -e '.id == null and .action == "REVIEW"' "$items" >/dev/null
classifier_result=$(jq -c '.[0].id = "invalid"' <<<"$review") bash "$helper" --copy-item --append
[[ $(<"$HOME/notification") == *'Already queued. Total items: 1' ]]
bash "$helper" --copy-item --append
[[ $(<"$HOME/notification") == *'Updated queued item. Total items: 1' ]]
cmp "$items" "$HOME/original"

# Mixed queues survive failed delivery and send in order on retry.
printf '%s\n\n' "$variant" >"$legacy_items"
if delivery_failed=yes bash "$helper" --send; then exit 1; fi
cmp "$items" "$HOME/original"
[[ $(<"$legacy_items") == "$variant" ]]
rm "$HOME/sent"
bash "$helper" --send
untracked='{"id":null,"action":"UNTRACKED","rule":null,"reasons":null}'
legacy_text="Classifier: $untracked"$'\n'"$variant"
[[ $(jq -r .text "$HOME/sent") == "List of the items I collected."$'\n\n'"$legacy_text"$'\n\n'"$review_text" ]]
[[ ! -e $items && ! -e $legacy_items ]]
rm "$HOME/sent"

# A tracked copy replaces a legacy entry in place without losing its neighbors.
printf '%s\n\n%s\n\n' "$clipboard" "$variant" >"$legacy_items"
bash "$helper" --copy-item --append
[[ ! -e $legacy_items && $(<"$HOME/notification") == *'Updated queued item. Total items: 2' ]]
jq -es --slurpfile original "$HOME/original" --arg variant "$variant" \
	'. == [$original[0], {text: $variant, id: null, action: "UNTRACKED"}]' "$items" >/dev/null
printf '%s\n\n' "$clipboard" >"$legacy_items"
bash "$helper" --clear
[[ ! -e $items && ! -e $legacy_items ]]

check_review() {
	local expected=$1 previous=$'Item Class: Boots\nRarity: Rare\nPrevious item' verdict=ERROR
	local meta='{"id":null,"action":"ERROR","rule":null,"reasons":null}'
	shift
	if [[ $classifier_result == "$review" ]]; then
		verdict=REVIEW
		meta=$review_meta
	fi
	printf '%s\n\n' "$previous" >"$legacy_items"
	bash "$helper" --copy-item --append
	check_header "$verdict"
	[[ $(<"$legacy_items") == "$previous" && ! -e $HOME/sent ]]
	jq -es --arg text "$clipboard" --argjson meta "$meta" \
		'length == 1 and .[0].text == $text and (.[0] | {id, action, rule, reasons}) == $meta' "$items" >/dev/null
	[[ $(<"$HOME/notification") == *"$expected"*'Items queued for AI: 2' ]]
	cp "$items" "$HOME/before-send"
	bash "$helper" --copy-item "$@"
	check_header "$verdict"
	cmp "$items" "$HOME/before-send"
	[[ $(jq -r .text "$HOME/sent") == "${2:-Here is the item.}"$'\n\n'"Classifier: $meta"$'\n'"$clipboard" ]]
	[[ $(<"$HOME/notification") == *"$expected"*'Item sent to your Ranger session.' ]]
	rm "$HOME/sent" "$items" "$legacy_items"
}

classifier_result=$review
check_review "Incomplete or unrecognised item data" --prompt "Check this"

# An empty profile behaves like an unset one. Keep paths with spaces intact.
POE2_CHARACTER_PROFILE='' check_review "Incomplete or unrecognised item data"
profile="$HOME/Wiki/games/poe2/my ranger.toml"
POE2_CHARACTER_PROFILE="$profile" expected_profile="$profile" check_review "Incomplete or unrecognised item data"

# The optional config can supply both settings without exporting them.
cat >"$HOME/.config/poe2-helper.env" <<'EOF'
POE2_OPENCODE_SESSION=test
POE2_CHARACTER_PROFILE="$HOME/Wiki/games/poe2/ranger.toml"
EOF
POE2_OPENCODE_SESSION='' expected_profile="$HOME/Wiki/games/poe2/ranger.toml" check_review "Incomplete or unrecognised item data"
rm "$HOME/.config/poe2-helper.env"

# Steam can print loader diagnostics from a helper process before the verdict.
overlay_warning="ERROR: ld.so: object 'gameoverlayrenderer.so' from LD_PRELOAD cannot be preloaded (wrong ELF class: ELFCLASS32): ignored." \
	LD_PRELOAD='' check_review "Incomplete or unrecognised item data" 2>"$HOME/overlay.log"
[[ $(<"$HOME/notification") != *gameoverlayrenderer* ]]
grep -q gameoverlayrenderer "$HOME/overlay.log"

local_result='{"action":"VENDOR","name":"Test Ring","rule":"test.local","reasons":["Discard"]}'
for classifier_result in '[]' "[$local_result,$local_result]"; do
	check_review "Expected one classifier result" --prompt "Check this"
done
classifier_result='[{"action":"UNKNOWN"}]' check_review "Unknown classifier action: UNKNOWN"
classifier_result='[{"action":"SALVAGE","reasons":["Missing name"]}]' check_review "Missing classifier item name"
classifier_result='[{"action":"VENDOR","name":"Test Ring","reasons":[1]}]' check_review "Invalid classifier reasons"
classifier_result='[{"action":"VENDOR","name":"Test Ring","reasons":[]}]' check_review "Missing classifier rule"
classifier_result=invalid classifier_stderr="Truncated response" check_review "Truncated response"
[[ $(<"$HOME/notification") == *'parse error'* ]]

# A failed command takes precedence over any verdict it printed.
classifier_result="[$local_result]"
classifier_status=1
export classifier_stderr='Cannot load <test.toml> & rules'
check_review "Cannot load &lt;test.toml&gt; &amp; rules"
if delivery_failed=yes bash "$helper" --copy-item; then exit 1; fi
check_header ERROR
[[ $(<"$HOME/notification") == *'Cannot load'*'Could not confirm delivery.'* ]]
rm "$HOME/sent"
classifier_stderr=
classifier_status=124
check_review "timed out after 2 seconds"
