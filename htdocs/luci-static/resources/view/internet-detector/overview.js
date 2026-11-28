'use strict';
'require view';
'require fs';
'require ui';
'require poll';
'require rpc';
'require dom';

/*
 * Internet Detector — Koka edition: сводная страница состояния.
 *
 * Статус самого детектора берётся из rpcd-плагина (luci.internet-detector:
 * Status / InetStatus / UIPoll), остальное измеряется здесь же на роутере:
 *   - ping до 1.1.1.1  → задержка и доступность;
 *   - nslookup через 127.0.0.1 → работает ли DNS;
 *   - UCI network + ip link ≈ список VPN (wireguard / amneziawg);
 *   - zerotier-cli -j info / listnetworks → ZeroTier;
 *   - ubus network.wireless status + iwinfo → Wi-Fi (SSID, канал, клиенты).
 */

const DET = 'luci.internet-detector';

const callStatus = rpc.declare({ object: DET, method: 'Status', expect: {} });
const callInet = rpc.declare({ object: DET, method: 'InetStatus', expect: {} });
const callUiPoll = rpc.declare({ object: DET, method: 'UIPoll', expect: {} });

const ICONS = {
	net: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round"%3E%3Ccircle cx="12" cy="12" r="9"/%3E%3Cpath d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/%3E%3C/svg%3E',
	dns: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"%3E%3Cpath d="M13 2 4.5 13.5H11L9.5 22 19 9.5h-6L13 2Z"/%3E%3C/svg%3E',
	vpn: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"%3E%3Cpath d="M12 3 5 5.7v5.5c0 4.3 2.9 7.6 7 9.8 4.1-2.2 7-5.5 7-9.8V5.7L12 3Z"/%3E%3Cpath d="M9.3 12.2 11.4 14.3l3.6-3.9"/%3E%3C/svg%3E',
	wifi: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round"%3E%3Cpath d="M2.6 8.4a15 15 0 0 1 18.8 0M5.7 12.2a10 10 0 0 1 12.6 0M8.8 15.9a5 5 0 0 1 6.4 0"/%3E%3Ccircle cx="12" cy="19.3" r="1.2" fill="black" stroke="none"/%3E%3C/svg%3E',
	wan: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"%3E%3Cpath d="M9 2v5M15 2v5"/%3E%3Cpath d="M6 7h12v4a6 6 0 0 1-6 6 6 6 0 0 1-6-6V7Z"/%3E%3Cpath d="M12 17v5"/%3E%3C/svg%3E'
};

/* ---------- запуск команд ---------- */

function run(cmd, args) {
	return fs.exec(cmd, args || []).catch(function (err) {
		return { code: -1, stdout: '', stderr: String((err && err.message) || err) };
	});
}

function notify(msg, type) {
	ui.addNotification(null, E('p', {}, msg), type || 'info');
}

function fmtMs(v) {
	return (typeof v === 'number' && v >= 0) ? (Math.round(v * 10) / 10) + ' мс' : '—';
}

function pill(text, kind) {
	return E('span', { class: 'idet-pill idet-' + (kind || 'muted') }, text);
}

function icon(kind) {
	return E('span', { class: 'idet-ico idet-ico-' + kind, 'aria-hidden': 'true',
		style: '--idet-icon:url("' + ICONS[kind].replace(/"/g, '%22') + '")' });
}

/* ---------- измерения ---------- */

function pingCheck(host) {
	return run('/bin/ping', [ '-c', '1', '-W', '2', host ]).then(function (res) {
		var out = (res.stdout || '') + (res.stderr || '');
		var m = out.match(/time[=<]\s*([0-9.]+)\s*ms/i);

		return { ok: res.code === 0, ms: m ? parseFloat(m[1]) : null };
	});
}

function dnsCheck() {
	var t0 = Date.now();

	return run('/usr/bin/nslookup', [ 'openwrt.org', '127.0.0.1' ]).then(function (res) {
		var out = (res.stdout || '') + (res.stderr || '');
		var ok = res.code === 0 && /Name:|Address:/i.test(out);

		return { ok: ok, ms: Date.now() - t0 };
	});
}

function vpnList() {
	return Promise.all([
		run('/sbin/uci', [ '-q', 'show', 'network' ]),
		run('/sbin/ip', [ '-o', 'link', 'show' ])
	]).then(function (res) {
		var uci = res[0].stdout || '';
		var links = res[1].stdout || '';
		var names = [];


		uci.split('\n').forEach(function (line) {
			var m = line.match(/^network\.([^.=]+)\.proto='(wireguard|amneziawg)'$/);

			if (m && names.indexOf(m[1]) < 0)
				names.push(m[1]);
		});

		return names.map(function (name) {
			var up = new RegExp(':\\s+' + name + ':.*\\bUP\\b').test(links);

			return { name: name, up: up };
		});
	});
}

function zerotierInfo() {
	return run('/usr/bin/zerotier-cli', [ '-j', 'info' ]).then(function (res) {
		if (res.code !== 0)
			return null;

		try {
			var info = JSON.parse(res.stdout || '{}');
			return { online: !!info.online, address: info.address || '', version: info.version || '' };
		}
		catch (e) {
			return null;
		}
	});
}

function wifiInfo() {
	return run('/bin/ubus', [ 'call', 'network.wireless', 'status' ]).then(function (res) {
		var data;

		try {
			data = JSON.parse(res.stdout || '{}');
		}
		catch (e) {
			return [];
		}

		var ifaces = [];

		Object.keys(data).forEach(function (radio) {
			var r = data[radio] || {};

			if (r.up === false)
				return;

			(r.interfaces || []).forEach(function (i) {
				if (i.ifname)
					ifaces.push({ ifname: i.ifname, radio: radio, stations: (i.stations || []).length });
			});
		});

		return Promise.all(ifaces.map(function (iface) {
			return run('/usr/bin/iwinfo', [ iface.ifname, 'info' ]).then(function (r) {
				var out = r.stdout || '';
				var essid = (out.match(/ESSID:\s*"([^"]*)"/) || [])[1] ||
					(out.match(/ESSID:\s*(\S+)/) || [])[1] || '';
				var ch = out.match(/Channel:\s*(\d+)\s*\(([0-9.]+)\s*GHz\)/);
				var mode = (out.match(/Mode:\s*(\w+)/) || [])[1] || '';

				return {
					ifname: iface.ifname,
					stations: iface.stations,
					ssid: essid,
					channel: ch ? ch[1] : '',
					band: ch ? (+ch[2] < 3 ? '2.4' : '5') : '',
					mode: mode === 'Master' ? 'точка доступа' : (mode || '')
				};
			});
		}));
	});
}

/* ---------- страница ---------- */

return view.extend({
	load: function () {
		return Promise.resolve();
	},

	render: function () {
		var self = this;

		this.state = {
			status: null,
			instances: [],
			wan: null,
			dns: null,
			vpn: [],
			zt: null,
			wifi: [],
			busy: false
		};

		this.hero = E('div', { class: 'idet-hero' }, E('em', {}, 'Проверяю…'));
		this.wanBox = E('div', { class: 'idet-card-body' }, '…');
		this.dnsBox = E('div', { class: 'idet-card-body' }, '…');
		this.vpnBox = E('div', { class: 'idet-card-body' }, '…');
		this.wifiBox = E('div', { class: 'idet-card-body' }, '…');

		var page = E('div', { class: 'cbi-map idet-page' }, [
			E('h2', { name: 'content' }, 'Internet Detector'),
			E('div', { class: 'cbi-map-descr' },
				'Сводка по подключению: интернет, DNS, VPN и Wi-Fi. Статус берётся у демона internet-detector, остальное измеряется на роутере.'),

			this.hero,

			E('div', { class: 'idet-grid' }, [
				this.card('wan', 'Интернет', this.wanBox),
				this.card('dns', 'DNS', this.dnsBox),
				this.card('vpn', 'VPN', this.vpnBox),
				this.card('wifi', 'Wi-Fi', this.wifiBox)
			]),

			E('div', { class: 'idet-actions' }, [
				this.button('Проверить сейчас', 'cbi-button-apply', function () {
					return callUiPoll().catch(function () { return null; }).then(function () {
						return self.probe();
					});
				}),
				this.button('Перезапустить WAN', 'cbi-button-neutral', function () {
					return run('/sbin/ifup', [ 'wan' ]).then(function () {
						notify('WAN: перезапуск запрошен', 'info');
					});
				}),
				this.button('Перезапустить Wi-Fi', 'cbi-button-neutral', function () {
					return run('/sbin/wifi', [ 'reload' ]).then(function () {
						notify('Wi-Fi: применяю настройки', 'info');
					});
				}),
				this.button('Перезапустить детектор', 'cbi-button-reset', function () {
					return run('/etc/init.d/internet-detector', [ 'restart' ]).then(function () {
						notify('Детектор перезапущен', 'info');
					});
				})
			]),

			E('style', {}, [
				'.idet-page .cbi-map-descr{margin-bottom:14px}',
				'.idet-hero{display:flex;flex-wrap:wrap;align-items:center;gap:14px;padding:16px 18px;margin-bottom:14px;',
				'border-radius:14px;border:1px solid color-mix(in srgb,var(--fs-border,#d6e0ee) 70%,transparent);',
				'background:color-mix(in srgb,var(--fs-panel,#fff) 88%,transparent)}',
				'.idet-hero-main{display:flex;align-items:center;gap:12px;flex:1 1 240px;min-width:0}',
				'.idet-hero-title{font-size:1.12rem;font-weight:700}',
				'.idet-hero-sub{font-size:.85em;color:var(--fs-faint,#94a3b8)}',
				'.idet-hero-stats{display:flex;gap:18px;flex-wrap:wrap}',
				'.idet-stat{display:flex;flex-direction:column;gap:2px}',
				'.idet-stat b{font-size:1.02rem}',
				'.idet-stat span{font-size:.75em;text-transform:uppercase;letter-spacing:.06em;color:var(--fs-dim,#64748b)}',
				'.idet-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-bottom:14px}',
				'.idet-card{border-radius:14px;border:1px solid color-mix(in srgb,var(--fs-border,#d6e0ee) 70%,transparent);',
				'background:color-mix(in srgb,var(--fs-panel,#fff) 88%,transparent);padding:14px 16px}',
				'.idet-card-head{display:flex;align-items:center;gap:10px;margin-bottom:10px;font-weight:600}',
				'.idet-ico{width:26px;height:26px;flex:0 0 auto;display:inline-block;background:currentColor;',
				'-webkit-mask:var(--idet-icon) center/contain no-repeat;mask:var(--idet-icon) center/contain no-repeat}',
				'.idet-ico-wan{color:var(--fs-accent,#4f46e5)}',
				'.idet-ico-dns{color:var(--fs-warn,#b45309)}',
				'.idet-ico-vpn{color:var(--fs-good,#15803d)}',
				'.idet-ico-wifi{color:#38bdf8}',
				'.idet-ico-net{color:var(--fs-accent,#4f46e5)}',
				'.idet-pill{display:inline-block;padding:2px 10px;border-radius:999px;font-size:.8em;font-weight:600}',
				'.idet-good{background:color-mix(in srgb,var(--fs-good,#15803d) 18%,transparent);color:var(--fs-good,#15803d)}',
				'.idet-warn{background:color-mix(in srgb,var(--fs-warn,#b45309) 18%,transparent);color:var(--fs-warn,#b45309)}',
				'.idet-bad{background:color-mix(in srgb,var(--fs-danger,#dc2626) 18%,transparent);color:var(--fs-danger,#dc2626)}',
				'.idet-muted{background:color-mix(in srgb,var(--fs-dim,#64748b) 16%,transparent);color:var(--fs-dim,#64748b)}',
				'.idet-row{display:flex;justify-content:space-between;gap:10px;padding:4px 0;font-size:.9em;border-bottom:1px dashed color-mix(in srgb,var(--fs-border,#d6e0ee) 60%,transparent)}',
				'.idet-row:last-child{border-bottom:0}',
				'.idet-row span{color:var(--fs-dim,#64748b)}',
				'.idet-actions{display:flex;gap:10px;flex-wrap:wrap}',
				'.idet-empty{color:var(--fs-faint,#94a3b8);font-style:italic}'
			].join(''))
		]);

		this.renderHero();
		this.probe();

		poll.add(L.bind(function () {
			return this.refreshStatus();
		}, this), 10);

		return page;
	},

	card: function (kind, title, body) {
		return E('div', { class: 'idet-card' }, [
			E('div', { class: 'idet-card-head' }, [ icon(kind), E('span', {}, title) ]),
			body
		]);
	},

	button: function (label, cls, handler) {
		var btn = E('button', { class: 'cbi-button ' + cls, type: 'button' }, label);

		btn.addEventListener('click', function (ev) {
			ev.preventDefault();

			if (btn.disabled)
				return;

			btn.disabled = true;
			Promise.resolve(handler()).catch(function (err) {
				notify(String((err && err.message) || err), 'error');
			}).then(function () {
				btn.disabled = false;
			});
		});

		return btn;
	},

	renderHero: function () {
		var st = this.state;
		/* Главный статус — по нашей же проверке (ping), потому что демон может
		 * ходить на заблокированные хосты и врать «нет интернета». */
		var inet = st.wan ? !!st.wan.ok
			: (st.instances.length ? st.instances.every(function (i) { return +i.inet === 1; }) : null);
		var detInet = st.instances.length ? st.instances.every(function (i) { return +i.inet === 1; }) : null;
		var running = st.status === 'running';
		var sub = running ? 'Демон internet-detector работает' : 'Демон internet-detector остановлен';

		if (detInet !== null && inet !== null && detInet !== inet)
			sub += detInet ? ' · его проверка: online' : ' · его проверка: offline (хосты демона недоступны)';

		var kind = inet === true ? 'good' : (inet === false ? 'bad' : 'muted');
		var label = inet === true ? 'Интернет есть' : (inet === false ? 'Интернета нет' : 'Нет данных');

		dom.content(this.hero, [
			E('div', { class: 'idet-hero-main' }, [
				icon('net'),
				E('div', {}, [
					E('div', { class: 'idet-hero-title' }, [ pill(label, kind) ]),
					E('div', { class: 'idet-hero-sub' }, sub)
				])
			]),
			E('div', { class: 'idet-hero-stats' }, [
				E('div', { class: 'idet-stat' },
					E('b', {}, fmtMs(st.wan && st.wan.ms)), E('span', {}, 'ping 1.1.1.1')),
				E('div', { class: 'idet-stat' },
					E('b', {}, st.dns ? (Math.round(st.dns.ms)) + ' мс' : '—'), E('span', {}, 'DNS')),
				E('div', { class: 'idet-stat' },
					E('b', {}, String(st.vpn.filter(function (v) { return v.up; }).length) + '/' + st.vpn.length),
					E('span', {}, 'VPN up')),
				E('div', { class: 'idet-stat' },
					E('b', {}, String(st.wifi.length)), E('span', {}, 'Wi-Fi сетей'))
			])
		]);
	},

	renderWan: function () {
		var st = this.state;
		var rows = [];

		if (!st.wan)
			rows.push(E('div', { class: 'idet-empty' }, 'Нет данных'));
		else {
			rows.push(E('div', { class: 'idet-row' }, [
				E('span', {}, 'Доступность'),
				pill(st.wan.ok ? 'есть' : 'нет', st.wan.ok ? 'good' : 'bad')
			]));
			rows.push(E('div', { class: 'idet-row' }, [ E('span', {}, 'Задержка'), E('b', {}, fmtMs(st.wan.ms)) ]));
		}

		st.instances.forEach(function (inst) {
			rows.push(E('div', { class: 'idet-row' }, [
				E('span', {}, 'Детектор: ' + inst.instance),
				pill(+inst.inet === 1 ? 'online' : 'offline', +inst.inet === 1 ? 'good' : 'bad')
			]));
		});

		dom.content(this.wanBox, rows);
	},

	renderDns: function () {
		var st = this.state;
		var rows = [];

		if (!st.dns) {
			rows.push(E('div', { class: 'idet-empty' }, 'Нет данных'));
		}
		else {
			rows.push(E('div', { class: 'idet-row' }, [
				E('span', {}, 'Разрешение имён'),
				pill(st.dns.ok ? 'работает' : 'не работает', st.dns.ok ? 'good' : 'bad')
			]));
			rows.push(E('div', { class: 'idet-row' }, [ E('span', {}, 'openwrt.org'), E('b', {}, st.dns.ms + ' мс') ]));
		}

		dom.content(this.dnsBox, rows);
	},

	renderVpn: function () {
		var st = this.state;
		var rows = [];

		st.vpn.forEach(function (v) {
			rows.push(E('div', { class: 'idet-row' }, [
				E('span', {}, v.name),
				pill(v.up ? 'поднят' : 'лежит', v.up ? 'good' : 'muted')
			]));
		});

		if (st.zt) {
			rows.push(E('div', { class: 'idet-row' }, [
				E('span', {}, 'ZeroTier' + (st.zt.address ? ' · ' + st.zt.address : '')),
				pill(st.zt.online ? 'online' : 'offline', st.zt.online ? 'good' : 'bad')
			]));
		}

		if (!rows.length)
			rows.push(E('div', { class: 'idet-empty' }, 'VPN-интерфейсов нет'));

		dom.content(this.vpnBox, rows);
	},

	renderWifi: function () {
		var st = this.state;
		var rows = [];

		st.wifi.forEach(function (w) {
			rows.push(E('div', { class: 'idet-row' }, [
				E('span', {}, (w.band ? w.band + ' ГГц · кан. ' + w.channel : w.ifname)),
				E('b', {}, (w.ssid || w.ifname) + (w.stations ? ' · ' + w.stations + ' кл.' : ''))
			]));
		});

		if (!rows.length)
			rows.push(E('div', { class: 'idet-empty' }, 'Wi-Fi не активен'));

		dom.content(this.wifiBox, rows);
	},

	refreshStatus: function () {
		var self = this;

		return Promise.all([
			callStatus().catch(function () { return null; }),
			callInet().catch(function () { return null; })
		]).then(function (res) {
			var st = self.state;

			st.status = res[0] && res[0].status ? res[0].status : null;
			st.instances = (res[1] && res[1].instances) || [];

			self.renderHero();
			self.renderWan();
		});
	},

	probe: function () {
		var self = this;
		var st = this.state;

		if (st.busy)
			return Promise.resolve();

		st.busy = true;

		return Promise.all([
			this.refreshStatus(),
			pingCheck('1.1.1.1'),
			dnsCheck(),
			vpnList(),
			zerotierInfo(),
			wifiInfo()
		]).then(function (res) {
			st.wan = res[1];
			st.dns = res[2];
			st.vpn = res[3];
			st.zt = res[4];
			st.wifi = res[5];

			self.renderHero();
			self.renderWan();
			self.renderDns();
			self.renderVpn();
			self.renderWifi();
		}).catch(function (err) {
			notify(String((err && err.message) || err), 'error');
		}).then(function () {
			st.busy = false;
		});
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
