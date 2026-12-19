/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "rtcd.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

static void set_nonblock_cloexec(int fd)
{
	int fl = fcntl(fd, F_GETFL, 0);

	if (fl >= 0)
		(void)fcntl(fd, F_SETFL, fl | O_NONBLOCK);
	(void)fcntl(fd, F_SETFD, FD_CLOEXEC);
}

static bool write_all_fd(int fd, const char *buf, size_t len)
{
	size_t off = 0;

	while (off < len) {
		ssize_t n = write(fd, buf + off, len - off);

		if (n < 0) {
			if (errno == EINTR)
				continue;
			return false;
		}
		off += (size_t)n;
	}
	return true;
}

static void client_reset(struct ipc_client *c)
{
	if (c->fd >= 0)
		close(c->fd);
	memset(c, 0, sizeof(*c));
	c->fd = -1;
}

bool ipc_init(struct rtcd_state *s)
{
	struct sockaddr_un sa;
	int i;

	for (i = 0; i < RTCD_MAX_CLIENTS; i++)
		s->clients[i].fd = -1;
	(void)mkdir(s->cfg.state_dir, 0755);
	(void)unlink(s->cfg.sock_path);

	s->unix_fd = socket(AF_UNIX, SOCK_STREAM, 0);
	if (s->unix_fd < 0)
		return false;
	set_nonblock_cloexec(s->unix_fd);
	memset(&sa, 0, sizeof(sa));
	sa.sun_family = AF_UNIX;
	snprintf(sa.sun_path, sizeof(sa.sun_path), "%.107s", s->cfg.sock_path);
	if (bind(s->unix_fd, (struct sockaddr *)&sa, sizeof(sa)) != 0 ||
	    listen(s->unix_fd, 8) != 0) {
		close(s->unix_fd);
		s->unix_fd = -1;
		return false;
	}
	(void)chmod(s->cfg.sock_path, 0660);
	return true;
}

void ipc_close(struct rtcd_state *s)
{
	int i;

	for (i = 0; i < RTCD_MAX_CLIENTS; i++)
		client_reset(&s->clients[i]);
	if (s->unix_fd >= 0) {
		close(s->unix_fd);
		s->unix_fd = -1;
	}
	(void)unlink(s->cfg.sock_path);
}

bool ipc_write_state_file(struct rtcd_state *s, uint64_t now_ms)
{
	static char buf[RTCD_STATE_CAP];
	size_t n = ring_format_state_json(s, now_ms, buf, sizeof(buf));
	int fd;

	if (n == 0)
		return false;
	fd = open(s->cfg.state_tmp, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
	if (fd < 0)
		return false;
	if (!write_all_fd(fd, buf, n)) {
		close(fd);
		(void)unlink(s->cfg.state_tmp);
		return false;
	}
	close(fd);
	if (rename(s->cfg.state_tmp, s->cfg.state_path) != 0) {
		(void)unlink(s->cfg.state_tmp);
		return false;
	}
	s->state_dirty = false;
	s->st.state_writes++;
	return true;
}

void ipc_accept_client(struct rtcd_state *s, uint64_t now_ms)
{
	int fd = accept(s->unix_fd, NULL, NULL);
	int i;

	if (fd < 0)
		return;
	set_nonblock_cloexec(fd);
	for (i = 0; i < RTCD_MAX_CLIENTS; i++) {
		if (s->clients[i].fd < 0) {
			s->clients[i].fd = fd;
			s->clients[i].req_len = 0;
			s->clients[i].deadline_ms = now_ms + 3000ULL;
			return;
		}
	}
	close(fd);
}

static void reply_and_close(struct ipc_client *c, const char *buf, size_t len)
{
	(void)write_all_fd(c->fd, buf, len);
	client_reset(c);
}

static void reply_action(struct rtcd_state *s, struct ipc_client *c,
			 bool ok, const char *msg, uint64_t now_ms)
{
	char out[256];
	int n;

	s->st.actions++;
	ds3231_poll(s, now_ms);
	(void)ipc_write_state_file(s, now_ms);
	n = snprintf(out, sizeof(out), "{\"ok\":%s,\"msg\":\"%s\"}\n",
		     ok ? "true" : "false", msg);
	reply_and_close(c, out, (size_t)n);
}

static void dispatch_history(struct rtcd_state *s, struct ipc_client *c,
			     const char *arg, bool json_wrap)
{
	uint32_t limit = (arg && *arg) ? (uint32_t)strtoul(arg, NULL, 10) : s->hist_cap;
	size_t cap = (size_t)s->hist_cap * 128U + 256U;
	char *buf = malloc(cap);
	size_t n;

	if (!buf) {
		reply_and_close(c, "{\"ok\":false,\"error\":\"oom\"}\n", 27);
		return;
	}
	n = ring_format_history(s, limit, json_wrap, buf, cap);
	reply_and_close(c, buf, n);
	free(buf);
}

static void dispatch_ctrl_action(struct rtcd_state *s, struct ipc_client *c,
				 const char *req, uint64_t now_ms)
{
	char msg[160] = "";
	int rate = 0, intcn = 0, bbsqw = 0, eosc = 1, en32 = 1;
	int which = 1, en = 0, h = 0, m = 0, sec = 0, dd = 1, dy = 0, mask = 0;
	bool ok;

	if (strncmp(req, "set_aging ", 10) == 0) {
		ok = ds3231_set_aging(s, atoi(req + 10), msg, sizeof(msg));
	} else if (strncmp(req, "set_ctrl ", 9) == 0 &&
		   sscanf(req + 9, "%d %d %d %d %d", &rate, &intcn, &bbsqw, &eosc, &en32) == 5) {
		ok = ds3231_set_ctrl(s, rate, intcn != 0, bbsqw != 0, eosc != 0, en32 != 0, msg, sizeof(msg));
	} else if (strncmp(req, "set_alarm ", 10) == 0 &&
		   sscanf(req + 10, "%d %d %d %d %d %d %d %d", &which, &en, &h, &m, &sec, &dd, &dy, &mask) == 8) {
		ok = ds3231_set_alarm(s, which, en != 0, h, m, sec, dd, dy != 0, mask, msg, sizeof(msg));
	} else {
		reply_and_close(c, "{\"ok\":false,\"msg\":\"invalid action arguments\"}\n", 46);
		return;
	}
	reply_action(s, c, ok, msg, now_ms);
}

static void dispatch_simple_action(struct rtcd_state *s, struct ipc_client *c,
				   const char *req, uint64_t now_ms)
{
	char msg[160] = "";
	bool ok;

	if (strncmp(req, "sync_sys_to_rtc", 15) == 0)
		ok = ds3231_sync_sys_to_rtc(s, strstr(req, "force") != NULL, msg, sizeof(msg));
	else if (strncmp(req, "sync_rtc_to_sys", 15) == 0)
		ok = ds3231_sync_rtc_to_sys(s, strstr(req, "force") != NULL, msg, sizeof(msg));
	else if (strcmp(req, "force_conv") == 0)
		ok = ds3231_force_conv(s, msg, sizeof(msg));
	else if (strcmp(req, "clear_osf") == 0)
		ok = ds3231_clear_flags(s, true, false, false, msg, sizeof(msg));
	else if (strcmp(req, "clear_alarms") == 0)
		ok = ds3231_clear_flags(s, false, true, true, msg, sizeof(msg));
	else if (strcmp(req, "clear_all_flags") == 0)
		ok = ds3231_clear_flags(s, true, true, true, msg, sizeof(msg));
	else {
		dispatch_ctrl_action(s, c, req, now_ms);
		return;
	}
	reply_action(s, c, ok, msg, now_ms);
}

static void dispatch_eeprom(struct rtcd_state *s, struct ipc_client *c, const char *arg)
{
	unsigned int off = 0, len = 256;
	char buf[1024];
	size_t n;

	if (arg && *arg)
		(void)sscanf(arg, "%u %u", &off, &len);
	n = ds3231_read_eeprom_page_json(s, off, len, buf, sizeof(buf));
	reply_and_close(c, buf, n);
}

static void dispatch_line(struct rtcd_state *s, struct ipc_client *c, uint64_t now_ms)
{
	static char buf[RTCD_STATE_CAP];
	char *nl = strchr(c->req, '\n');

	if (nl)
		*nl = '\0';
	if (strcmp(c->req, "status") == 0) {
		size_t n = ring_format_state_json(s, now_ms, buf, sizeof(buf));
		reply_and_close(c, buf, n);
	} else if (strncmp(c->req, "history", 7) == 0) {
		dispatch_history(s, c, c->req[7] == ' ' ? c->req + 8 : "", true);
	} else if (strncmp(c->req, "export", 6) == 0) {
		dispatch_history(s, c, c->req[6] == ' ' ? c->req + 7 : "", false);
	} else if (strncmp(c->req, "eeprom", 6) == 0) {
		dispatch_eeprom(s, c, c->req[6] == ' ' ? c->req + 7 : "");
	} else {
		dispatch_simple_action(s, c, c->req, now_ms);
	}
}

void ipc_handle_client(struct rtcd_state *s, int idx, uint64_t now_ms)
{
	struct ipc_client *c = &s->clients[idx];
	ssize_t n;

	if (c->fd < 0)
		return;
	n = read(c->fd, c->req + c->req_len, sizeof(c->req) - 1 - c->req_len);
	if (n <= 0) {
		if (n < 0 && (errno == EAGAIN || errno == EINTR))
			return;
		client_reset(c);
		return;
	}
	c->req_len += (size_t)n;
	c->req[c->req_len] = '\0';
	if (strchr(c->req, '\n') || c->req_len + 1 >= sizeof(c->req))
		dispatch_line(s, c, now_ms);
}

void ipc_expire_clients(struct rtcd_state *s, uint64_t now_ms)
{
	int i;

	for (i = 0; i < RTCD_MAX_CLIENTS; i++) {
		if (s->clients[i].fd >= 0 && now_ms >= s->clients[i].deadline_ms)
			client_reset(&s->clients[i]);
	}
}

int ipc_client_run(const char *sock_path, const char *request)
{
	struct sockaddr_un sa;
	char buf[8192];
	int fd;
	ssize_t n;

	fd = socket(AF_UNIX, SOCK_STREAM, 0);
	if (fd < 0)
		return 1;
	memset(&sa, 0, sizeof(sa));
	sa.sun_family = AF_UNIX;
	snprintf(sa.sun_path, sizeof(sa.sun_path), "%s", sock_path);
	if (connect(fd, (struct sockaddr *)&sa, sizeof(sa)) != 0) {
		close(fd);
		return 1;
	}
	if (!write_all_fd(fd, request, strlen(request)) || !write_all_fd(fd, "\n", 1)) {
		close(fd);
		return 1;
	}
	while ((n = read(fd, buf, sizeof(buf))) > 0)
		(void)write_all_fd(STDOUT_FILENO, buf, (size_t)n);
	close(fd);
	return 0;
}
