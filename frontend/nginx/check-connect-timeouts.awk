# Reads `nginx -T` (the proxy's whole configuration) and fails unless connecting to an upstream gives up within 2 s
# everywhere (E66, #842): an unindented `proxy_connect_timeout` in conf.d/default.conf (http level there, so every
# location inherits it; snippets are unindented too, but sit inside locations) and none anywhere above 2 s. CI runs it:
#   docker run --rm … vclubroom-proxy:ci sh -c '/docker-entrypoint.sh nginx -T 2>/dev/null' | awk -f <this file>
/^# configuration file / { file = $4; next }
{
    line = $0; sub(/#.*/, "", line)          # comments say nothing
    if (line ~ /^proxy_connect_timeout[ \t]/ && file == "/etc/nginx/conf.d/default.conf:") top = 1
    # Every occurrence, also one after a `{` or another directive on the same line.
    while (match(line, /(^|[ \t;{])proxy_connect_timeout[ \t]+[^ \t;]+/)) {
        v = substr(line, RSTART, RLENGTH); sub(/.*proxy_connect_timeout[ \t]+/, "", v)
        line = substr(line, RSTART + RLENGTH)
        if (v ~ /ms$/) ms = v + 0
        else if (v ~ /h$/) ms = v * 3600000
        else if (v ~ /m$/) ms = v * 60000
        else ms = v * 1000                   # "2s", or a bare number: seconds
        if (ms > 2000) { printf "line %d: proxy_connect_timeout %s is above 2 s\n", NR, v; bad = 1 }
        n++
    }
}
END {
    if (!top) { print "no http-level proxy_connect_timeout: locations fall back to nginx's 60 s"; bad = 1 }
    if (bad) exit 1
    printf "%d proxy_connect_timeout, none above 2 s, one at http level\n", n
}
