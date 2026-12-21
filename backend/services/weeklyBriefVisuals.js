import { createWeeklyLines } from './weeklyChartPng.js';
const blue = '#2360b9',
  green = '#08745f',
  rust = '#be562c',
  muted = '#465f72';
const color = [blue, green];
const tones = ['#d57950', '#dce6ee', '#9bcad1', '#55a69d', '#107d70'];
const text = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
const table = (body, css = '') =>
  `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;width:100%;${css}">${body}</table>`;
const row = (cells) => '<tr>' + cells + '</tr>';
const cell = (value, style = '') => `<td style="vertical-align:top;${style}">${value}</td>`;
export const note = (s) =>
  `<p style="font-size:13px;line-height:1.55;color:${muted};margin:6px 0">${text(s)}</p>`;
export const heading = (s) =>
  `<h2 style="margin:22px 0 10px;color:#143548;font-size:19px;line-height:1.3">${text(s)}</h2>`;
export function visuals({ t, fmt, date, embedded, attachments, prefix = 'weekly' }) {
  const labels = {
    meeting_hours: t('Koosolekud', 'Meetings'),
    focus_time: t('Koosolekuvaba aeg (90+ min)', 'Meeting-free time (90+ min)'),
    after_hours: t('Töövälised sõnumid', 'After-hours messages'),
    email_after_hours: t('Töövälised e-kirjad', 'After-hours email'),
    recurring_hours: t('Korduvad koosolekud', 'Recurring meetings'),
  };
  function trend(group, keys, title, suffix) {
    const series = keys
      .map((key) => group.metrics.find((m) => m.key === key))
      .filter((m) => m?.points.some((p) => Number.isFinite(p.value)));
    if (!series.length) return '';
    const image = createWeeklyLines(series).toString('base64');
    const contentId = prefix + '-' + suffix;
    if (embedded) attachments.push({ filename: contentId + '.png', content: image, contentId });
    const src = embedded ? 'cid:' + contentId : 'data:image/png;base64,' + image;
    const legend = series
      .map(
        (m, i) =>
          `<span style="display:inline-block;font-size:14px;color:${color[i]};font-weight:bold;margin:0 12px 4px 0">● ${text(labels[m.key])}</span>`
      )
      .join('');
    const dates = row(
      series[0].points
        .map((p) => cell(text(date(p.start)), 'font-size:13px;color:#455e70;padding:3px 0'))
        .join('')
    );
    const numbers = series
      .map((m, i) =>
        row(
          m.points
            .map((p) =>
              cell(
                text(fmt(p.value, m.unit)),
                'font-size:14px;font-weight:bold;color:' + color[i] + ';padding:2px 0'
              )
            )
            .join('')
        )
      )
      .join('');
    const broken = series.some((m) => m.points.some((p, i) => i && !p.continuous));
    return (
      heading(title) +
      legend +
      `<img src="${src}" width="560" alt="${text(title)}" style="display:block;width:100%;height:auto;max-width:560px;border:0;margin-top:8px">` +
      table(dates + numbers, 'text-align:center;') +
      (broken
        ? note(
            t(
              'Katkendjoon tähistab erinevat andmekatvust. Puuduvad väärtused jäävad ühendamata.',
              'A dashed line marks a change in coverage. Missing values leave a gap.'
            )
          )
        : '')
    );
  }
  function example() {
    const strip = (label, intervals) => {
      const cells = intervals
        .map(
          (minutes, i) =>
            `<td bgcolor="${i % 2 ? '#cd6944' : '#81c4ad'}" width="${(100 * minutes) / 480}%" height="18" style="line-height:18px;font-size:1px;border-right:1px solid white">&nbsp;</td>`
        )
        .join('');
      return note(label) + table(row(cells));
    };
    return (
      heading(t('Näide kaheksatunnisest päevast', 'Example of an eight-hour day')) +
      note(
        t(
          'Mõlemas näites on kaks tundi koosolekuid. Oranž näitab koosolekuid ja roheline vaba aega.',
          'Both examples have two hours of meetings. Orange shows meetings and green shows open time.'
        )
      ) +
      strip(
        t(
          'Hajali koosolekud · 3 tundi pikkades plokkides',
          'Scattered meetings · 3 hours in long blocks'
        ),
        [60, 30, 60, 30, 90, 30, 90, 30, 60]
      ) +
      strip(
        t(
          'Koondatud koosolekud · 6 tundi pikkades plokkides',
          'Grouped meetings · 6 hours in long blocks'
        ),
        [120, 120, 240]
      ) +
      table(
        row(cell('09:00') + cell('13:00', 'text-align:center') + cell('17:00', 'text-align:right')),
        'font-size:13px;color:#465f72;margin-top:5px;'
      )
    );
  }
  function distribution(free) {
    if (!free) return '';
    if (!free.current) return example();
    const bins = [t('Koosolekud', 'Meetings'), '<30 min', '30–59 min', '60–89 min', '90+ min'];
    function bar(d, label) {
      if (!d) return '';
      const sum = d.minutes.reduce((n, x) => n + x, 0);
      if (!sum) return '';
      const cells = d.minutes
        .map((n, i) =>
          n
            ? `<td bgcolor="${tones[i]}" width="${((100 * n) / sum).toFixed(2)}%" height="24" style="font-size:1px;line-height:24px;border-right:2px solid white">&nbsp;</td>`
            : ''
        )
        .join('');
      return (
        `<p style="margin:12px 0 5px;font-size:14px">${label} · <strong>${fmt((100 * d.minutes[4]) / sum, '%')}</strong> ${t('vähemalt 90-minutilistes plokkides', 'in blocks of 90+ min')}</p>` +
        table(row(cells))
      );
    }
    const d = free.current,
      total = d.minutes.reduce((sum, n) => sum + n, 0);
    return (
      heading(t('Kuidas tööaeg jagunes?', 'How was the working day divided?')) +
      bar(free.previous, t('Eelmine nädal', 'Prior week')) +
      bar(d, t('Viimane nädal', 'Latest week')) +
      '<div style="font-size:13px;margin:9px 0">' +
      bins
        .map(
          (name, i) =>
            `<span style="display:inline-block;margin:0 10px 4px 0"><b style="color:${tones[i]}">■</b> ${text(name)} ${fmt((100 * d.minutes[i]) / total, '%')}</span>`
        )
        .join('') +
      '</div>' +
      note(
        t(
          'Viimase nädala jaotus. Värvid näitavad koosolekuid ja vabade ajavahemike pikkust.',
          'Latest week. Colours show meetings and the lengths of open blocks.'
        )
      ) +
      example()
    );
  }
  function comparisons(comparison) {
    if (!comparison) return '';
    let result = '';
    const roles = [
      ['employees', t('Töötajad ilma juhtideta', 'Employees excluding managers'), blue],
      ['managers', t('Juhid', 'Managers'), rust],
      ['organisation', t('Kogu organisatsioon', 'Whole organisation'), muted],
    ];
    if (comparison.roles.length)
      result += heading(t('Juhtide ja töötajate võrdlus', 'Managers and employees'));
    for (const m of comparison.roles) {
      const max = m.unit === '%' ? 100 : Math.max(1, ...roles.map(([key]) => m[key]));
      result += `<h3 style="font-size:15px;margin:17px 0 7px;">${text(labels[m.key])}${m.unit === 'h' ? t(' inimese kohta', ' per person') : ''}</h3>`;
      for (const [key, label, color] of roles) {
        const pct = (100 * m[key]) / max;
        result +=
          table(
            row(
              cell(label, 'font-size:14px;padding:7px 0 3px') +
                cell(
                  '<b>' + fmt(m[key], m.unit) + '</b>',
                  'width:26%;text-align:right;font-size:14px;padding-top:7px'
                )
            )
          ) +
          table(
            row(
              (pct
                ? `<td width="${pct.toFixed(2)}%" bgcolor="${color}" height="10" style="font-size:1px">&nbsp;</td>`
                : '') +
                (pct < 100
                  ? `<td bgcolor="#edf2f6" height="10" style="font-size:1px">&nbsp;</td>`
                  : '')
            )
          );
      }
    }
    const teams = comparison.departments;
    if (teams.length) {
      const tr = (name, m, g, header = false) =>
        row(
          [name, m, g]
            .map((v, i) =>
              cell(
                text(v),
                `font-size:14px;overflow-wrap:anywhere;line-height:1.4;padding:9px 2px;border-bottom:1px solid #deeaee;${i ? 'width:32%;text-align:right;' : 'width:36%;'}${header ? 'font-weight:bold;color:#315368;' : ''}`
              )
            )
            .join('')
        );
      result +=
        heading(t('Osakonnad', 'Departments')) +
        note(
          t(
            'Viimase nädala keskmine töötaja kohta, juhid välja arvatud.',
            'Latest weekly average per employee, excluding managers.'
          )
        ) +
        table(
          tr(
            t('Osakond', 'Department'),
            t('Koosolekud', 'Meetings'),
            t('Vaba 90+ min', 'Open 90+ min'),
            true
          ) +
            teams
              .map((d) =>
                tr(d.name, fmt(d.values.meeting_hours, 'h'), fmt(d.values.focus_time, 'h'))
              )
              .join('')
        );
    }
    if (!comparison.roles.length || !teams.length)
      result += note(
        t(
          'Võrdluses kuvatakse ainult rühmad, mille kohta on piisavalt andmeid ja kus säilib osalejate privaatsus.',
          'Comparisons include only groups with enough data to protect contributors.'
        )
      );
    return result;
  }
  return { trend, distribution, comparisons };
}
