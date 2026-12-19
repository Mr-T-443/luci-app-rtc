CC ?= gcc
CFLAGS ?= -std=c11 -O2 -ftree-vectorize -Wall -Wextra -Werror -ffunction-sections -fdata-sections
LDFLAGS ?= -Wl,--gc-sections
SRCS := src/main.c src/ds3231.c src/ring.c src/ipc.c

.PHONY: all san test audit clean

all: rtcd

rtcd: $(SRCS) src/rtcd.h
	$(CC) $(CFLAGS) $(SRCS) $(LDFLAGS) -o $@

san: $(SRCS) src/rtcd.h
	$(CC) -std=c11 -O1 -g -Wall -Wextra -Werror -fsanitize=address,undefined -fno-omit-frame-pointer $(SRCS) -o rtcd-san

test: san all
	sh -n root/etc/init.d/rtcd
	python3 -m json.tool root/usr/share/rpcd/acl.d/luci-app-rtc.json >/dev/null
	python3 -m json.tool root/usr/share/luci/menu.d/luci-app-rtc.json >/dev/null
	python3 tests/test-rtcd.py ./rtcd-san
	python3 tests/test-rtcd.py ./rtcd
	node --check htdocs/luci-static/resources/view/status/rtc/dashboard.js
	node --check htdocs/luci-static/resources/view/status/rtc/chrony.js
	node --check htdocs/luci-static/resources/view/status/rtc/config.js
	node --check htdocs/luci-static/resources/view/status/include/26_rtc.js
	node tests/test-views.cjs

audit: test
	@if command -v actionlint >/dev/null 2>&1; then actionlint; fi
	@if command -v cppcheck >/dev/null 2>&1; then cppcheck --enable=warning,performance,portability --error-exitcode=1 src/; fi
	@if command -v lizard >/dev/null 2>&1; then lizard -C 10 src/*.c htdocs/luci-static/resources/view/status/rtc/*.js htdocs/luci-static/resources/view/status/include/*.js; fi

clean:
	rm -f rtcd rtcd-san
