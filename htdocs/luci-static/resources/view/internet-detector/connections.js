'use strict';
'require view';
'require form';
'require uci';
'require ui';

/* Соединения для индикаторов на дашборде Koka.
 * Тип задаёт иконку: internet — глобус, vpn — щит, dns — молния, wifi — волны.
 * Имя можно писать кириллицей. */

const CONF = 'internet-detector-ui';

return view.extend({
	load: function () {
		return uci.load(CONF);
	},

	render: function () {
		var m, s, o;

		m = new form.Map(CONF, 'Соединения',
			'Каждая запись — индикатор на главном дашборде. Тип определяет иконку. Имя можно писать кириллицей.');

		s = m.section(form.GridSection, 'connection', 'Соединения');
		s.addremove = true;
		s.anonymous = true;
		s.sortable = true;

		o = s.option(form.Value, 'name', 'Название');
		o.rmempty = false;
		o.placeholder = 'Например: Рабочий VPN';

		o = s.option(form.ListValue, 'type', 'Тип');
		o.value('internet', 'Интернет — глобус');
		o.value('vpn', 'VPN — щит');
		o.value('dns', 'DNS — молния');
		o.value('wifi', 'Wi-Fi — волны');
		o.default = 'internet';
		o.rmempty = false;

		o = s.option(form.Value, 'iface', 'Интерфейс (для VPN)');
		o.placeholder = 'zmwarp';
		o.modalonly = false;
		o.depends('type', 'vpn');

		o = s.option(form.Value, 'host', 'Хост для ping (для интернета)');
		o.placeholder = '1.1.1.1';
		o.depends('type', 'internet');

		o = s.option(form.Flag, 'enabled', 'Включено');
		o.default = '1';
		o.rmempty = false;

		return m.render();
	},

	handleSaveApply: function (ev, mode) {
		return this.handleSave(ev).then(function () {
			return uci.apply();
		});
	}
});
