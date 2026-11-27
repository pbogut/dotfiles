-- nvim --headless -u NONE -i NONE -n -l assets/tests/nvim_agent_review.lua
local fn = vim.fn
local plugin = fn.fnamemodify('dot_config/nvim/local/agent-review/lua/agent-review.lua', ':p')
local spec = vim.iter(dofile('dot_config/nvim/lua/pbogut/plugins/local.lua')):find(function(p) return p[1] == 'agent-review' end)
local tmp = fn.tempname()
vim.env.XDG_STATE_HOME = tmp .. '/state'
local root = tmp .. '/project'
fn.mkdir(root .. '/.git', 'p')
fn.writefile({ 'one', 'two', 'three' }, root .. '/file')
local review = dofile(plugin)
vim.cmd.edit(root .. '/file')
local cwd = root .. '/nested dir'
fn.mkdir(cwd)
vim.cmd.lcd(fn.fnameescape(cwd))

local function saved()
  local path = fn.glob(fn.stdpath('state') .. '/agent-review/*.json')
  return vim.json.decode(fn.readfile(path)[1])
end

local function comment(range, text)
  local source = vim.api.nvim_get_current_win()
  vim.cmd(range .. 'ReviewComment')
  assert(vim.api.nvim_win_get_config(0).relative == 'win')
  vim.api.nvim_buf_set_lines(0, 0, -1, false, vim.split(text, '\n'))
  vim.cmd.write()
  assert(vim.api.nvim_get_current_win() == source)
end

local choices, prompt, acknowledge = {}, nil, nil
local switch
local herdr, picker, picker_title
vim.ui.select = function(items, opts, reply)
  if items[1] and items[1].location then
    picker, picker_title = vim.tbl_map(opts.format_item, items), opts.prompt
  end
  local item = items[table.remove(choices, 1)]
  if item then assert(opts.format_item(item) ~= '') end
  reply(item)
end
local function choose(...) choices = { ... } end
vim.system = function(args, opts, cb)
  local function respond(data) cb({ code = 0, stdout = vim.json.encode(data), stderr = '' }) end
  if args[1] == 'herdr-app' then
    assert(herdr, 'Herdr must be opt-in')
    if herdr == 'missing' then error('ENOENT') end
    respond({
      spaces = herdr == 'empty' and {} or {
        {
          id = 'w1',
          folder = root,
          tabs = {
            { name = 'oc-1', terminals = { { terminal = 't1', app = 'opencode' } } },
            { name = 'dupa-34', terminals = { { terminal = 't2', app = 'opencode' }, { terminal = 't3', app = 'zsh' } } },
            { name = 'stale', terminals = { { terminal = 't4', app = 'opencode' } } },
          },
        },
        { folder = tmp .. '/other', tabs = { { name = 'elsewhere', terminals = { { terminal = 't5', app = 'opencode' } } } } },
      },
    })
  elseif args[1] == 'hc' then
    assert(vim.json.decode(opts.stdin).method == 'terminal.list')
    local function term(address, id, pid)
      return {
        address = address, foreground = { pid = 123 },
        labels = { ['pbogut.oc.session'] = id, ['pbogut.oc.session-pid'] = pid or '123' },
      }
    end
    respond({
      result = {
        terminals = {
          term('t1', 'sesB'), term('t2', 'sesCustom'), term('t3', 'sesA'),
          term('t4', 'sesA', '99'), term('t5', 'sesA'),
        },
      },
    })
  elseif args[3] == 'session.get' then
    assert(args[5] == 'sessionID=sesCustom')
    respond({ data = { title = 'Agent B', id = 'sesCustom', location = { directory = cwd } } })
  elseif args[3] == 'session.list' then
    assert(opts.cwd == root and vim.list_contains(args, 'directory=' .. root))
    if vim.list_contains(args, 'cursor=next') then
      respond({ data = { { title = 'Agent B', id = 'sesB', location = { directory = root } } } })
    else
      respond({
        data = {
          { title = 'Sibling', id = 'sesOther', location = { directory = tmp .. '/other' } },
          { title = 'Agent A', id = 'sesA', location = { directory = root } },
        },
        cursor = { next = 'next' },
      })
    end
  elseif args[3] == 'session.switchAgent' then
    assert(opts.cwd == root)
    switch = {
      id = args[5]:match('^sessionID=(.+)$'),
      agent = vim.json.decode(args[7]).agent,
      reply = function(ok) cb({ code = ok and 0 or 1, stdout = '', stderr = ok and '' or 'unknown agent' }) end,
    }
  elseif args[3] == 'session.prompt' then
    local id = args[5]:match('^sessionID=(.+)$')
    prompt = { id = id, text = vim.json.decode(args[7]).text }
    acknowledge = function(ok)
      if ok then
        respond({ data = { sessionID = id } })
      else
        cb({ code = 1, stderr = 'offline' })
      end
    end
  else
    error('Unexpected request: ' .. vim.inspect(args))
  end
end
local function wait(f) assert(vim.wait(1000, f), 'Timed out waiting for review') end
local function start_send(command)
  acknowledge = nil
  vim.cmd(command)
  wait(function() return acknowledge ~= nil end)
end
local function expect_switch(command, agent, id)
  switch, acknowledge = nil, nil
  vim.cmd(command)
  wait(function() return switch end)
  assert(switch.agent == agent and switch.id == id and not acknowledge)
end
comment('1,2', 'Why both?\n\nWhat about null?')
vim.cmd('1ReviewComment')
assert(table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), '\n') == 'Why both?\n\nWhat about null?')
vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'discard this' })
vim.cmd('normal q')
assert(saved().draft[1].text == 'Why both?\n\nWhat about null?')
comment('1', 'Explain both')
assert(#saved().draft == 1 and saved().draft[1].text == 'Explain both')
choose(2)
start_send('ReviewSend')
assert(picker_title == 'Send feedback')
local original = prompt.text
assert(
  prompt.id == 'sesB' and original:find('file:1-2', 1, true) and original:find('two') and original:find('Explain both')
)
comment('3', 'Work in progress')
acknowledge(true)
wait(function() return #saved().history == 1 end)
assert(#saved().draft == 1 and saved().draft[1].text == 'Work in progress', vim.inspect(saved()))
assert(saved().history[1].session.id == 'sesB')

review.setup({ review_begin = 'Start', review_end = 'Finish', feedback_mode = 'reviewer' })
choose(1, 2)
expect_switch('ReviewResend', 'reviewer', 'sesA')
switch.reply(true)
wait(function() return acknowledge end)
assert(vim.deep_equal(picker, { '* Agent B  sesB', '  Agent A  sesA' }), vim.inspect(picker))
assert(prompt.id == 'sesA' and prompt.text == original)
acknowledge(true)
wait(function() return #saved().history == 2 end)
assert(saved().draft[1].text == 'Work in progress')
choose(1)
vim.cmd('ReviewRestore!')
assert(#saved().draft == 2 and saved().history[1].kind == 'before merge')
assert(#saved().history[1].comments == 1)
comment('1', 'Revised question')
choose(2)
vim.cmd('ReviewRestore!')
assert(#saved().draft == 2 and saved().draft[2].text == 'Revised question')
choose(2)
vim.cmd('ReviewRestore')
assert(#saved().draft == 1 and saved().draft[1].text == 'Work in progress')
assert(#saved().history[1].comments == 2 and saved().history[1].kind == 'unsent')

choose(0)
vim.cmd.ReviewRestore()
assert(saved().history[1].kind == 'unsent' and #saved().draft == 1)
local failed = false
vim.notify = function(_, level)
  if level == vim.log.levels.ERROR then failed = true end
end
review.setup({ feedback_mode = 'plan', approval_mode = 'build' })
choose(1)
expect_switch('ReviewSend', 'plan', 'sesA')
local unsent = saved()
switch.reply(false)
wait(function() return failed end)
assert(not acknowledge and vim.deep_equal(saved(), unsent))
failed = false
review.setup({ approval_mode = 'build' }) -- Feedback has no mode override.
choose(1)
start_send('ReviewSend')
acknowledge(false)
wait(function() return failed end)
assert(#saved().draft == 1 and saved().history[1].kind == 'unsent')

-- Load from disk as on a new launch, after the file's lines have moved.
fn.writefile({ 'zero', 'one', 'two', 'three' }, root .. '/file')
dofile(plugin)
vim.cmd('edit!')
local marks = vim.api.nvim_buf_get_extmarks(0, vim.api.nvim_get_namespaces()['agent-review'], 0, -1, {})
assert(#marks == 1 and marks[1][2] == 3, 'missing restored gutter mark')

comment('4', '') -- remove the remaining line comment
local function general(text, cmd)
  vim.cmd(cmd or 'ReviewSendWithComment')
  assert(vim.api.nvim_win_get_config(0).relative == 'editor')
  vim.api.nvim_buf_set_lines(0, 0, -1, false, vim.split(text, '\n'))
  vim.cmd.write()
end
review = dofile(plugin)
review.setup({ review_begin = '', review_end = '' })
choose(1)
acknowledge = nil
general('One thought\nfor the whole review.')
wait(function() return acknowledge end)
assert(prompt.text == 'One thought\nfor the whole review.')
acknowledge(true)
wait(function() return #saved().draft == 0 end)

vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'A', 'B', 'C', 'D', 'E' })
comment('1,5', 'Whole file')
comment('2,4', 'Three lines')
review.setup({ review_begin = 'Begin here', review_end = 'End here' })
choose(2)
acknowledge = nil
general('General\nfeedback')
wait(function() return acknowledge end)
assert(prompt.text == table.concat({
  'Begin here',
  'General\nfeedback',
  'file:1-5\n    A\n    ...\n    E\n\nWhole file',
  'file:2-4\n    B\n    C\n    D\n\nThree lines',
  'End here',
}, '\n\n'), prompt.text)
acknowledge(true)
wait(function() return #saved().draft == 0 end)
local before = #saved().history
picker, prompt = nil, nil
choose(0)
vim.cmd.ReviewSend()
wait(function() return picker ~= nil end)
assert(picker_title == 'Approve review' and not prompt and #saved().history == before)
-- Plain sends share the draft and picker, but have separate wrappers and agent.
review.setup({ review_begin = 'Review only', feedback_mode = 'reviewer', approval_mode = 'build' })
switch, acknowledge, picker = nil, nil, nil
vim.cmd.AgentSend()
assert(not switch and not acknowledge and not picker)
choose(1)
general('Just a message', 'AgentSendWithComment')
wait(function() return acknowledge end)
assert(picker_title == 'Send message' and not switch and prompt.text == 'Just a message')
acknowledge(true)
wait(function() return saved().history[1].kind == 'message' end)
assert(#saved().draft == 0)

review.setup({ send_mode = 'plan', send_begin = 'Header', send_end = 'Footer', feedback_mode = 'reviewer' })
comment('1', 'Check this')
choose(0)
picker, acknowledge = nil, nil
general('One detail', 'AgentSendWithComment')
wait(function() return picker end)
assert(not switch and not acknowledge and #saved().draft == 2)
choose(1)
expect_switch('AgentSend', 'plan', saved().history[1].session.id)
switch.reply(true)
wait(function() return acknowledge end)
local plain = 'Header\n\nOne detail\n\nfile:1-1\n    A\n\nCheck this\n\nFooter'
assert(prompt.text == plain and #saved().draft == 2)
acknowledge(true)
wait(function() return #saved().draft == 0 end)
assert(saved().history[1].message == plain)
choose(1, 1)
expect_switch('ReviewResend', 'plan', saved().history[1].session.id)
switch.reply(true)
wait(function() return acknowledge end)
assert(prompt.text == plain)
acknowledge(true)
wait(function() return #saved().history == before + 3 end)

before = #saved().history
review.setup({ review_approve = 'LGTM', feedback_mode = 'plan', approval_mode = 'build' })
choose(1)
expect_switch('ReviewSend', 'build', saved().history[1].session.id)
switch.reply(true)
wait(function() return acknowledge end)
assert(prompt.text == 'LGTM' and #saved().history == before)
acknowledge(true)
wait(function() return saved().history[1].kind == 'approved' end)
assert(saved().history[1].message == 'LGTM')
comment('1', 'Still pending after dismissing the picker')
review.setup({ feedback_mode = 'plan' }) -- Resending an approval must not use the feedback mode.
choose(1, 2)
start_send('ReviewResend')
assert(prompt.text == 'LGTM' and picker_title == 'Approve review')
acknowledge(true)
wait(function() return #saved().history == before + 2 end)
assert(saved().history[1].kind == 'approved' and #saved().draft == 1)
review.setup({ filter_herdr_app = true })
for _, mode in ipairs({ 'live', 'empty', 'missing' }) do
  herdr, picker = mode, nil
  choose(0)
  vim.cmd.ReviewSend()
  wait(function() return picker ~= nil end)
  assert(#picker == 2, vim.inspect(picker))
  if mode == 'live' then
    assert(picker[1]:find('oc-1 · Agent B  sesB', 1, true), vim.inspect(picker))
    assert(picker[2]:find('dupa-34 · Agent B  sesCustom', 1, true), vim.inspect(picker))
    choose(2)
    start_send('AgentSend')
    assert(prompt.id == 'sesCustom' and picker_title == 'Send message')
    failed = false
    acknowledge(false)
    wait(function() return failed end)
  else
    assert(not table.concat(picker):find(' · ', 1, true))
  end
end

-- Exercise the configured mapping in both modes, including unsaved buffer text.
local ask_map = vim.iter(spec.keys):find(function(map) return map[1] == '<space>oa' end)
vim.keymap.set(ask_map.mode, ask_map[1], ask_map[2])
local function open_ask(selection)
  if selection then vim.cmd.normal({ selection, bang = true }) end
  vim.cmd.normal(' oa')
  assert(vim.api.nvim_win_get_config(0).title[1][1] == ' Ask agent ')
end
local function write_question()
  vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'What does this do?' })
  vim.cmd.write()
end
review.setup({ send_mode = 'build', feedback_mode = 'plan', send_begin = 'Message only' })
vim.api.nvim_buf_set_lines(0, 0, -1, false, { 'left café right', 'line 2', 'line 3', 'line 4', 'line 5' })
local pending = saved().draft
local function expect_ask(keys, quote)
  local count = #saved().history
  choose(2)
  acknowledge, switch = nil, nil
  open_ask(keys)
  write_question()
  wait(function() return acknowledge or switch end)
  assert(not switch and picker_title == 'Ask agent' and prompt.id == picker[2]:match('(ses%S+)$'))
  assert(prompt.text == quote .. '\n\nWhat does this do?', prompt.text)
  acknowledge(true)
  wait(function() return #saved().history == count + 1 end)
  assert(saved().history[1].kind == 'ask' and vim.deep_equal(saved().draft, pending))
end
expect_ask('gg0wv3l', 'file:1-1\n    café')
expect_ask('G0V4k', 'file:1-5\n    left café right\n    line 2\n    line 3\n    line 4\n    line 5')
expect_ask('2G0' .. vim.keycode('<C-v>') .. '2jl', 'file:2-4\n    li\n    li\n    li')
vim.cmd.normal({ '4G', bang = true })
expect_ask(nil, 'file:4-4\n    line 4')

local after_asks = saved()
picker, switch, acknowledge = nil, nil, nil
open_ask()
vim.cmd('normal q')
open_ask()
vim.cmd.write() -- Empty question.
open_ask()
assert(not picker and not switch and not acknowledge)
choose(0)
write_question()
wait(function() return picker end)
assert(not switch and not acknowledge and vim.deep_equal(saved(), after_asks))

review.setup({ ask_mode = 'reader', ask_begin = 'Header', ask_end = 'Footer' })
choose(1)
open_ask()
write_question()
wait(function() return switch end)
assert(switch.agent == 'reader' and not acknowledge)
switch.reply(true)
wait(function() return acknowledge end)
local wrapped = 'Header\n\nfile:4-4\n    line 4\n\nWhat does this do?\n\nFooter'
assert(prompt.text == wrapped)
acknowledge(true)
wait(function() return saved().history[1].message == wrapped end)
choose(1, 1)
expect_switch('ReviewResend', 'reader', saved().history[1].session.id)
switch.reply(true)
wait(function() return acknowledge end)
assert(prompt.text == wrapped)
failed = false
acknowledge(false)
wait(function() return failed end)
assert(#saved().history == #after_asks.history + 1 and vim.deep_equal(saved().draft, pending))

-- OneShot uses the Ask editor but submits directly to a fresh archived run.
local oneshot_map = vim.iter(spec.keys):find(function(map) return map[1] == '<space>oo' end)
vim.keymap.set(oneshot_map.mode, oneshot_map[1], oneshot_map[2])
local function open_oneshot()
  vim.cmd.normal(' oo')
  assert(vim.api.nvim_win_get_config(0).title[1][1] == ' OneShot ')
end
local before_oneshot, previous_system = saved(), vim.system
local function screen_cell(row, offset)
  local start = fn.screenpos(vim.api.nvim_get_current_win(), row, 1)
  return fn.screenstring(start.row, start.col + offset)
end
local function spinner_on(row)
  local glyph = screen_cell(row, 0)
  local code = fn.char2nr(glyph)
  if code >= 0x2800 and code <= 0x28ff then
    assert(screen_cell(row, 1) == ' ', 'Expected a space after the spinner')
    return glyph
  end
end
local calls, args, opts, complete = 0, nil, nil, nil
vim.system = function(cmd, options, cb)
  calls, args, opts, complete = calls + 1, cmd, options, cb
end
review.setup({ oneshot_mode = 'build' }) -- Exercise the run with no model override.
open_oneshot()
vim.cmd('normal q')
open_oneshot()
vim.cmd.write() -- Empty prompt.
open_oneshot()
write_question()
wait(function() return complete end)
assert(calls == 1 and vim.deep_equal(args, { 'opencode', 'run', '--archived', '--agent', 'build' }), vim.inspect(args))
assert(opts.cwd == root and opts.stdin == 'file:4-4\n    line 4\n\nWhat does this do?')
vim.cmd('redraw!')
local first_frame = assert(spinner_on(4))
assert(screen_cell(4, 2) == 'n', 'The overlay must not shift the text of "line 4"')
assert(not spinner_on(3) and not spinner_on(5))
local tick = vim.b.changedtick
wait(function()
  local frame = spinner_on(4)
  return frame and frame ~= first_frame
end)
assert(vim.b.changedtick == tick, 'Animation must not edit the buffer')
failed = false
complete({ code = 1, stderr = 'offline' })
wait(function() return failed end)
assert(vim.bo.modified and vim.deep_equal(saved(), before_oneshot))
vim.cmd('redraw!')
assert(screen_cell(4, 0) == 'l' and screen_cell(4, 1) == 'i')

review.setup({ oneshot_begin = 'Start', oneshot_end = 'End', oneshot_model = 'provider/model#variant' })
complete = nil
vim.cmd.normal({ 'ggV4j', bang = true })
open_oneshot()
write_question()
wait(function() return complete end)
assert(calls == 2 and vim.deep_equal(args, { 'opencode', 'run', '--archived', '--model', 'provider/model#variant' }))
assert(opts.stdin == 'Start\n\nfile:1-5\n    left café right\n    line 2\n    line 3\n    line 4\n    line 5\n\nWhat does this do?\n\nEnd')
vim.cmd('redraw!')
local frame = assert(spinner_on(1))
for row = 2, 5 do
  assert(spinner_on(row) == frame, 'Missing synchronized spinner on line ' .. row)
end
vim.api.nvim_buf_set_lines(0, 0, 0, false, { 'outside selection' })
vim.cmd('redraw!')
assert(not spinner_on(1) and spinner_on(2) and spinner_on(6))
local finish_first = complete
complete = nil
open_oneshot()
write_question()
wait(function() return complete end)
failed = false
complete({ code = 1, stderr = 'offline' })
wait(function() return failed end)
vim.cmd('redraw!')
assert(spinner_on(6), 'The first OneShot is still running')
vim.cmd.write()
fn.writefile({ 'Updated by OneShot', 'line 2', 'line 3', 'line 4', 'line 5' }, root .. '/file')
finish_first({ code = 0, stdout = '', stderr = '' })
wait(function() return fn.getline(1) == 'Updated by OneShot' end)
assert(vim.deep_equal(saved(), before_oneshot))
vim.cmd('redraw!')
for row = 1, 5 do
  assert(screen_cell(row, 0) == fn.getline(row):sub(1, 1))
end
vim.system = previous_system

local errors = {}
vim.notify = function(msg, level)
  if level == vim.log.levels.ERROR then table.insert(errors, msg) end
end
local statefile = fn.glob(fn.stdpath('state') .. '/agent-review/*.json')
vim.cmd('2ReviewComment')
local editor = vim.api.nvim_get_current_buf()
vim.api.nvim_buf_set_lines(editor, 0, -1, false, { 'Keep this on save failure' })
assert(fn.rename(statefile, statefile .. '.bak') == 0)
fn.mkdir(statefile) -- An atomic file rename cannot replace a directory.
vim.cmd.write()
assert(#errors == 1 and vim.api.nvim_get_current_buf() == editor and vim.bo.modified)
assert(fn.getline(1) == 'Keep this on save failure')
assert(fn.delete(statefile, 'd') == 0 and fn.rename(statefile .. '.bak', statefile) == 0)
vim.cmd.write()
assert(saved().draft[2].text == 'Keep this on save failure')

-- The send acknowledgement runs after the command and picker have both returned.
choose(1)
start_send('ReviewSend')
assert(fn.rename(statefile, statefile .. '.bak') == 0)
fn.mkdir(statefile)
acknowledge(true)
wait(function() return #errors == 2 end)
assert(fn.delete(statefile, 'd') == 0 and fn.rename(statefile .. '.bak', statefile) == 0)
assert(#saved().draft == 2)

fn.writefile({ 'broken json' }, statefile)
dofile(plugin)
vim.cmd('edit!')
assert(#errors == 3 and errors[3] == 'Invalid review file: ' .. statefile)
assert(fn.readfile(statefile)[1] == 'broken json')

vim.cmd.lcd(fn.fnameescape(tmp))
vim.cmd.edit(fn.fnameescape(tmp .. '/outside'))
for _, cmd in ipairs({
  'ReviewSend', 'ReviewSendWithComment', 'ReviewRestore', 'ReviewResend', 'AgentSend', 'AgentSendWithComment',
}) do
  errors = {}
  vim.cmd(cmd)
  assert(vim.deep_equal(errors, { 'Review needs a Git worktree' }))
end
fn.delete(tmp, 'rf')
print('agent-review tests passed')
