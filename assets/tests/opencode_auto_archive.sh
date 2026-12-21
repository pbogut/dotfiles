#!/usr/bin/env bash
set -euo pipefail

script=$(realpath "$(dirname "$0")/../../dot_scripts/executable_opencode-auto-archive")
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export fixture OPENCODE_DB=chat.db OPENCODE_PASSWORD=test OPENCODE_SESSION_ID=ses_current

opencode() {
	[[ $1 == api && ! -v OPENCODE_DB && ! -v OPENCODE_PASSWORD ]] || return 1
	case "$2 $3" in
	'get /api/session/active')
		echo '{"data":{"ses_running":{"type":"running"}}}'
		;;
	'get /api/session?archived=false&parentID=null&limit='*)
		jq -n --arg dir "$fixture" '
			{ id: "ses_old", location: {directory: ($dir + "/old checkout\n")}, time: {updated: 1} } as $s |
			{data: [
				($s | .time = {updated: ((now - 15 * 86400) * 1000), viewed: (now * 1000)}),
				($s | .id = "ses_exists" | .location.directory = $dir),
				($s | .id = "ses_invalid" | .location.directory = "/dev/null/child"),
				($s | .id = "ses_idle" | .time.idle = ((now - 13 * 86400) * 1000)),
				($s | .id = "ses_busy" | .time.busy = 2),
				($s | .id = "ses_recent" | .time.updated = (now * 1000)),
				($s | .id = "ses_running"),
				($s | .id = "ses_current"),
				($s | .id = "ses_archived" | .time.archived = 1),
				($s | .id = "ses_child" | .parentID = "ses_old")
			], cursor: {next: "more/+"}}'
		;;
	'get /api/session?'*'cursor=more%2F%2B')
		[[ ${fail_page:-} != yes ]] || return 1
		jq -n --arg dir "$fixture" '{data: [
			{id: "ses_changed", location: {directory: ($dir + "/gone")}, time: {updated: 1}}
		], cursor: {next: null}}'
		;;
	'get /api/session/ses_old')
		jq -n --arg dir "$fixture" '{data: {
			id: "ses_old", location: {directory: ($dir + "/old checkout\n")},
			time: {updated: ((now - 15 * 86400) * 1000), viewed: (now * 1000)}
		}}'
		;;
	'get /api/session/ses_changed')
		jq -n --arg dir "$fixture" '{data: {
			id: "ses_changed", location: {directory: ($dir + "/gone")}, time: {updated: (now * 1000)}
		}}'
		;;
	'patch /api/session/'*)
		printf '%s %s %s\n' "$3" "$4" "$5" >>"$fixture/patches"
		;;
	*) return 1 ;;
	esac
}
export -f opencode

preview=$(bash "$script" --dry-run)
[[ $preview == *"Would archive ses_old"* && $preview == *"Would archive ses_changed"* ]]
[[ $preview == *"Matching sessions: 2" && ! -e $fixture/patches ]]

if fail_page=yes bash "$script"; then
	exit 1
fi
[[ ! -e $fixture/patches ]]

bash "$script"
[[ $(<"$fixture/patches") == '/api/session/ses_old --data {"archived":true}' ]]
