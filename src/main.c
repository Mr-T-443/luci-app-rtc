/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "rtcd.h"

#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static volatile sig_atomic_t g_stop;

static void on_sig(int sig)
{
	(void)sig;
	g_stop = 1;
}

static void cfg_defaults(struct rtcd_cfg *c)
{
	memset(c, 0, sizeof(*c));
	c->i2c_bus = 0;
	c->i2c_addr = 0x68;
	snprintf(c->rtc_dev, sizeof(c->rtc_dev), "/dev/rtc0");
	snprintf(c->rtc_sys, sizeof(c->rtc_sys), "rtc0");
	snprintf(c->pps_sys, sizeof(c->pps_sys), "pps0");
	snprintf(c->eeprom_path, sizeof(c->eeprom_path), "/sys/bus/i2c/devices/0-0057/eeprom");
	snprintf(c->state_dir, sizeof(c->state_dir), "/var/run/rtc");
	c->poll_s = 2U;
	c->history_cap = RTCD_DEF_HISTORY;
	c->auto_sync_s = 10800U;
	c->apply_hw = false;
	c->eosc_enable = true;
	c->bbsqw = false;
	c->intcn = false;
	c->en32khz = true;
	c->sqw_rate = 0;
	c->aging_offset = 0;
}

static void apply_opt_hw(struct rtcd_cfg *c, int opt, const char *arg)
{
	if (opt == 'A')
		c->apply_hw = atoi(arg) != 0;
	else if (opt == 'Q')
		c->sqw_rate = atoi(arg) & 3;
	else if (opt == 'N')
		c->intcn = atoi(arg) != 0;
	else if (opt == 'B')
		c->bbsqw = atoi(arg) != 0;
	else if (opt == 'O')
		c->eosc_enable = atoi(arg) != 0;
	else if (opt == 'K')
		c->en32khz = atoi(arg) != 0;
	else if (opt == 'G')
		c->aging_offset = atoi(arg);
}

static void apply_opt_dev(struct rtcd_cfg *c, int opt, const char *arg)
{
	if (opt == 'b')
		c->i2c_bus = atoi(arg);
	else if (opt == 'a')
		c->i2c_addr = (int)strtol(arg, NULL, 0);
	else if (opt == 'd')
		snprintf(c->rtc_dev, sizeof(c->rtc_dev), "%.60s", arg);
	else if (opt == 'r')
		snprintf(c->rtc_sys, sizeof(c->rtc_sys), "%.60s", arg);
	else if (opt == 'P')
		snprintf(c->pps_sys, sizeof(c->pps_sys), "%.60s", arg);
	else if (opt == 'e')
		snprintf(c->eeprom_path, sizeof(c->eeprom_path), "%.107s", arg);
	else
		apply_opt_hw(c, opt, arg);
}

static void apply_opt(struct rtcd_cfg *c, int opt, const char *arg)
{
	if (opt == 's')
		snprintf(c->state_dir, sizeof(c->state_dir), "%.84s", arg);
	else if (opt == 'R')
		snprintf(c->sys_root, sizeof(c->sys_root), "%.84s", arg);
	else if (opt == 'p') {
		unsigned long v = strtoul(arg, NULL, 10);
		c->poll_s = (v >= 1 && v <= 60) ? (uint32_t)v : 2U;
	} else if (opt == 'H')
		c->history_cap = (uint32_t)strtoul(arg, NULL, 10);
	else if (opt == 'S')
		c->auto_sync_s = (uint32_t)strtoul(arg, NULL, 10);
	else
		apply_opt_dev(c, opt, arg);
}

static int build_pollfds(const struct rtcd_state *s, struct pollfd *pfds, int *cidx)
{
	int nfds = 0, i;

	pfds[nfds].fd = s->unix_fd;
	pfds[nfds].events = POLLIN;
	cidx[nfds++] = -1;
	for (i = 0; i < RTCD_MAX_CLIENTS; i++) {
		if (s->clients[i].fd >= 0) {
			pfds[nfds].fd = s->clients[i].fd;
			pfds[nfds].events = POLLIN;
			cidx[nfds++] = i;
		}
	}
	return nfds;
}

static int next_timeout_ms(const struct rtcd_state *s, uint64_t now_ms)
{
	uint64_t next_poll = s->st.last_poll_mono_ms + (uint64_t)s->cfg.poll_s * 1000ULL;

	if (next_poll <= now_ms)
		return 10;
	return (next_poll - now_ms > 5000ULL) ? 5000 : (int)(next_poll - now_ms);
}

static void maintenance_tick(struct rtcd_state *s, uint64_t now_ms)
{
	char msg[128];

	ipc_expire_clients(s, now_ms);
	if (now_ms >= s->st.last_poll_mono_ms + (uint64_t)s->cfg.poll_s * 1000ULL)
		ds3231_poll(s, now_ms);
	if (s->cfg.auto_sync_s > 0 && s->snap.ntp_synced &&
	    now_ms >= s->st.last_sync_mono_ms + (uint64_t)s->cfg.auto_sync_s * 1000ULL)
		(void)ds3231_sync_sys_to_rtc(s, false, msg, sizeof(msg));
	if (s->state_dirty)
		(void)ipc_write_state_file(s, now_ms);
}

static void run_loop(struct rtcd_state *s)
{
	struct pollfd pfds[1 + RTCD_MAX_CLIENTS];
	int cidx[1 + RTCD_MAX_CLIENTS];

	while (!g_stop) {
		uint64_t now_ms = rtcd_mono_ms();
		int nfds = build_pollfds(s, pfds, cidx);
		int rc = poll(pfds, (nfds_t)nfds, next_timeout_ms(s, now_ms));

		now_ms = rtcd_mono_ms();
		if (rc > 0) {
			int i;

			for (i = 0; i < nfds; i++) {
				if ((pfds[i].revents & (POLLIN | POLLHUP | POLLERR)) == 0)
					continue;
				if (cidx[i] == -1)
					ipc_accept_client(s, now_ms);
				else
					ipc_handle_client(s, cidx[i], now_ms);
			}
		}
		maintenance_tick(s, now_ms);
	}
}

int main(int argc, char **argv)
{
	static struct rtcd_state st;
	const char *client_sock = NULL;
	char msg[128];
	int opt;

	cfg_defaults(&st.cfg);
	st.unix_fd = -1;
	while ((opt = getopt(argc, argv, "b:a:d:r:P:e:s:R:p:H:S:A:Q:N:B:O:K:G:C:")) != -1) {
		if (opt == 'C')
			client_sock = optarg;
		else
			apply_opt(&st.cfg, opt, optarg);
	}
	if (client_sock)
		return ipc_client_run(client_sock, optind < argc ? argv[optind] : "status");

	snprintf(st.cfg.sock_path, sizeof(st.cfg.sock_path), "%s/rtcd.sock", st.cfg.state_dir);
	snprintf(st.cfg.state_path, sizeof(st.cfg.state_path), "%s/state.json", st.cfg.state_dir);
	snprintf(st.cfg.state_tmp, sizeof(st.cfg.state_tmp), "%s/.state.tmp", st.cfg.state_dir);

	if (!ring_init(&st, st.cfg.history_cap) || !ipc_init(&st)) {
		ipc_close(&st);
		ring_free(&st);
		return 1;
	}
	signal(SIGPIPE, SIG_IGN);
	signal(SIGINT, on_sig);
	signal(SIGTERM, on_sig);
	st.st.start_mono_ms = rtcd_mono_ms();
	st.st.last_sync_mono_ms = st.st.start_mono_ms;
	if (st.cfg.apply_hw)
		(void)ds3231_apply_cfg(&st, msg, sizeof(msg));
	ds3231_poll(&st, st.st.start_mono_ms);
	(void)ipc_write_state_file(&st, st.st.start_mono_ms);

	run_loop(&st);

	ipc_close(&st);
	ring_free(&st);
	return 0;
}
