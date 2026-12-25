# Paperboard shell integration for bash. Loads the user's ~/.bashrc as an
# interactive shell would, then marks prompts and commands (OSC 133) and the
# folder (OSC 7).
if [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi

if [ -z "${__pb_loaded:-}" ]; then
__pb_loaded=1
__pb_running=0
__pb_ready=0
__pb_status=0
__pb_histnum=

__pb_osc() { builtin printf '\033]%s\007' "$1"; }

__pb_urlencode() {
    local LC_ALL=C s="$1" out= c i
    for (( i = 0; i < ${#s}; i++ )); do
        c="${s:i:1}"
        case "$c" in
            [a-zA-Z0-9/._~-]) out+="$c" ;;
            *) builtin printf -v c '%%%02X' "'$c"; out+="$c" ;;
        esac
    done
    builtin printf '%s' "$out"
}

__pb_history() {
    local line
    line=$(HISTTIMEFORMAT= builtin history 1)
    if [[ "$line" =~ ^[[:space:]]*([0-9]+)[*]?[[:space:]]+(.*)$ ]]; then
        __pb_line_num="${BASH_REMATCH[1]}"
        __pb_line="${BASH_REMATCH[2]}"
    else
        __pb_line_num=
        __pb_line=
    fi
}

# a command is about to run: the first one after a prompt
__pb_command_start() {
    __pb_ready=0
    __pb_running=1
    __pb_osc "133;C;cmdline_url=$(__pb_urlencode "$1")"
}

# the prompt is about to show: the last command ended with $1
__pb_prompt() {
    # first, as whoever hears that a command ended may ask where that left it
    __pb_osc "7;file://${HOSTNAME}$(__pb_urlencode "$PWD")"
    if [ "$__pb_running" = 1 ]; then
        __pb_osc "133;D;$1"
        __pb_running=0
    fi
    if [[ "$PS1" != *'133;A'* ]]; then PS1='\[\033]133;A\007\]'"$PS1"; fi
}

if [ -n "${bash_preexec_imported:-}${__bp_imported:-}" ]; then
    # bash-preexec owns the hooks: join them
    __pb_bp_preexec() { __pb_command_start "$1"; }
    __pb_bp_precmd() { __pb_prompt "$?"; }
    preexec_functions+=(__pb_bp_preexec)
    precmd_functions+=(__pb_bp_precmd)
else
    __pb_front() { __pb_status=$?; __pb_ready=0; return $__pb_status; }
    __pb_back() {
        __pb_prompt "$__pb_status"
        __pb_history
        __pb_histnum="$__pb_line_num"
        __pb_ready=1
        return $__pb_status
    }
    __pb_debug() {
        [ "$__pb_ready" = 1 ] || return 0
        [ -n "${COMP_LINE:-}" ] && return 0
        # an empty line runs nothing; the prompt's own command comes first
        case "$BASH_COMMAND" in __pb_front*) __pb_ready=0; return 0 ;; esac
        __pb_history
        # a line the history didn't keep (ignorespace) is not named
        if [ "$__pb_line_num" != "$__pb_histnum" ]; then
            __pb_command_start "$__pb_line"
        else
            __pb_command_start ""
        fi
    }
    __pb_user_trap=
    __pb_existing=$(builtin trap -p DEBUG)
    if [ -n "$__pb_existing" ]; then
        __pb_take() { __pb_user_trap="$3"; }
        eval "__pb_take ${__pb_existing#trap }"
        unset -f __pb_take
    fi
    unset __pb_existing
    builtin trap '__pb_debug; if [ -n "$__pb_user_trap" ]; then eval "$__pb_user_trap"; fi' DEBUG
    if [[ "$(declare -p PROMPT_COMMAND 2>/dev/null)" == "declare -a"* ]]; then
        PROMPT_COMMAND=(__pb_front "${PROMPT_COMMAND[@]}" __pb_back)
    else
        PROMPT_COMMAND="__pb_front${PROMPT_COMMAND:+; $PROMPT_COMMAND}; __pb_back"
    fi
fi
fi
