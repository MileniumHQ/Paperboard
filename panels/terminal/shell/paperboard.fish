if status is-interactive; and not set -q __pb_loaded
    set -g __pb_loaded 1
    function __pb_osc
        printf '\e]%s\a' $argv[1]
    end
    function __pb_folder
        __pb_osc "7;file://"(prompt_hostname)(string escape --style=url -- $PWD)
    end
    function __pb_preexec --on-event fish_preexec
        __pb_osc "133;C;cmdline_url="(string escape --style=url -- $argv[1])
    end
    function __pb_postexec --on-event fish_postexec
        set -l code $status
        # first, as whoever hears that a command ended may ask where that left it
        __pb_folder
        __pb_osc "133;D;$code"
    end
    function __pb_prompt --on-event fish_prompt
        __pb_folder
        __pb_osc "133;A"
    end
end
