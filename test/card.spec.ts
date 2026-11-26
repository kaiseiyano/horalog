import { describe, expect, it } from 'vitest';
import { CardColor, cleanName, renderCard } from '../src/card';
import type { CardRecord } from '../src/repo';

const jst = (iso: string) => Date.parse(`${iso}:00+09:00`) / 1000;

function record(overrides: {
	start: string;
	end?: string;
	breaks?: [string, string?][];
	deleted?: boolean;
	name?: string | null;
	monthHours?: number;
	id?: number;
}): CardRecord {
	return {
		session: {
			id: overrides.id ?? 42,
			user_id: 'u1',
			started_at: jst(overrides.start),
			ended_at: overrides.end ? jst(overrides.end) : null,
			channel_id: null,
			message_id: null,
			rev: 0,
			deleted_at: overrides.deleted ? 1 : null,
		},
		name: overrides.name === undefined ? 'John Doe' : overrides.name,
		breaks: (overrides.breaks ?? []).map(([start, end]) => ({ started_at: jst(start), ended_at: end ? jst(end) : null })),
		monthSeconds: (overrides.monthHours ?? 30) * 3600,
	};
}

describe('renderCard', () => {
	it('just clocked in: Working, lime, no parentheses on Rest', () => {
		const card = renderCard(record({ start: '2026-11-25T03:10' }), jst('2026-11-25T03:10'));
		expect(card).toEqual({
			title: '`John Doe (30.00h)`',
			description: '`Status: Working`\n`Work: 00:00 (03:10 - )`\n`Rest: 00:00`',
			color: 0xb3ff00,
			footer: { text: '#42 · 2026-11-25' },
		});
	});

	it('break just started: Resting, cyan, open break shown without an end', () => {
		const card = renderCard(record({ start: '2026-11-25T03:10', breaks: [['2026-11-25T04:00']] }), jst('2026-11-25T04:00'));
		expect(card.description).toBe('`Status: Resting`\n`Work: 00:50 (03:10 - )`\n`Rest: 00:00 (04:00 - )`');
		expect(card.color).toBe(0x00d5ff);
	});

	it('back from a break: Working again, with the break listed', () => {
		const card = renderCard(
			record({ start: '2026-11-25T03:10', breaks: [['2026-11-25T04:00', '2026-11-25T04:40']] }),
			jst('2026-11-25T04:40'),
		);
		expect(card.description).toBe('`Status: Working`\n`Work: 00:50 (03:10 - )`\n`Rest: 00:40 (04:00 - 04:40)`');
		expect(card.color).toBe(CardColor.Working);
	});

	it('finished with two breaks: grey, breaks joined with a bar', () => {
		const card = renderCard(
			record({
				start: '2026-11-25T03:10',
				end: '2026-11-25T05:30',
				breaks: [
					['2026-11-25T04:00', '2026-11-25T04:40'],
					['2026-11-25T05:00', '2026-11-25T05:15'],
				],
			}),
			jst('2026-11-25T09:00'), // a finished card does not depend on when it is drawn
		);
		expect(card.description).toBe('`Status: Finished`\n`Work: 01:25 (03:10 - 05:30)`\n`Rest: 00:55 (04:00 - 04:40 | 05:00 - 05:15)`');
		expect(card.color).toBe(0xc5c6ca);
	});

	it('redrawn in the middle of a break: the open break counts as rest, not work', () => {
		const card = renderCard(record({ start: '2026-11-25T09:00', breaks: [['2026-11-25T12:00']] }), jst('2026-11-25T12:30'));
		expect(card.description).toBe('`Status: Resting`\n`Work: 03:00 (09:00 - )`\n`Rest: 00:30 (12:00 - )`');
	});

	it('deleted: keeps the times, says Deleted, red', () => {
		const card = renderCard(record({ start: '2026-11-25T09:00', end: '2026-11-25T18:00', deleted: true }), jst('2026-11-26T09:00'));
		expect(card.description).toBe('`Status: Deleted`\n`Work: 09:00 (09:00 - 18:00)`\n`Rest: 00:00`');
		expect(card.color).toBe(CardColor.Deleted);
	});

	it('shows the month total with two decimals and the JST start date in the footer', () => {
		const card = renderCard(
			record({ id: 7, start: '2026-12-01T00:30', end: '2026-12-01T02:00', monthHours: 132.5 }),
			jst('2026-12-01T02:00'),
		);
		expect(card.title).toBe('`John Doe (132.50h)`');
		expect(card.footer).toEqual({ text: '#7 · 2026-12-01' }); // still Nov 30 in UTC
	});

	it('an overnight session shows plain clock times and the full duration', () => {
		const card = renderCard(record({ start: '2026-11-25T22:00', end: '2026-11-26T01:30' }), jst('2026-11-26T01:30'));
		expect(card.description).toContain('`Work: 03:30 (22:00 - 01:30)`');
		expect(card.footer?.text).toBe('#42 · 2026-11-25');
	});

	it('keeps a hostile display name inside its inline code', () => {
		const card = renderCard(record({ start: '2026-11-25T09:00', name: 'Eve` @everyone\n**x**' }), jst('2026-11-25T09:00'));
		expect(card.title).toBe("`Eve' @everyone **x** (30.00h)`");
	});

	it('falls back when the name is unknown or blank', () => {
		expect(renderCard(record({ start: '2026-11-25T09:00', name: null }), 0).title).toBe('`Unknown (30.00h)`');
		expect(cleanName('  \n ')).toBe('Unknown');
		expect(cleanName('x'.repeat(100))).toHaveLength(64);
	});
});
