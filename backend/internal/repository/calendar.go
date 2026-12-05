package repository

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/thienduchuutran/church-website/backend/internal/model"
)

type CalendarRepository struct {
	pool *pgxpool.Pool
}

func NewCalendarRepository(pool *pgxpool.Pool) *CalendarRepository {
	return &CalendarRepository{pool: pool}
}

// calendarRawRead reports whether a read wants each row's own stored text with
// no translation applied, signalled by an empty locale.
//
// This used to be `locale != "" && locale != "en"` - "en" counted as raw because
// the source column WAS English by definition. Migration 000013 broke that
// equivalence: a Vietnamese-authored row needs a translation to serve an English
// viewer, so "en" is now an ordinary target locale and only "" means raw.
//
// The raw path still has real callers - the PATCH diff in UpdateEvent compares
// against what is actually stored, and UpsertMonthNote reads the prior note for
// its source_locale. Both would be wrong if handed a translation.
func calendarRawRead(locale string) bool {
	return strings.TrimSpace(locale) == ""
}

// GetEventsByMonth returns all calendar events for the given year and month.
//
// Each row is served in `locale` when a translation exists, and in its own
// source_locale otherwise. The direction is per row, not per request: one month
// can legitimately hold an English-authored event and a Vietnamese-authored one,
// and a single viewer needs both rendered in their own language.
//
// An empty locale returns raw stored text - see calendarRawRead.
func (r *CalendarRepository) GetEventsByMonth(ctx context.Context, year, month int, locale string) ([]model.CalendarEvent, error) {
	if calendarRawRead(locale) {
		rows, err := r.pool.Query(ctx,
			// Overlap, not equality: a multi-day span belongs to this month if
			// its [date, end_date] range intersects the month - so a camp that
			// starts in April and ends in May shows up in BOTH months. A
			// single-day event (end_date NULL) collapses to date via COALESCE.
			`SELECT e.id, e.date::text, e.end_date::text, to_char(e.start_time, 'HH24:MI'), e.title, e.event_type, e.icon, e.private_address, e.address_public, e.place_id, e.color, e.notes, e.admin_id, e.created_at, e.updated_at, e.source_locale,
			        -- The rule comes from the series ANCHOR, not from this row.
			        -- Only the anchor stores one, so reading e.recurrence_rule
			        -- here would tell a generated occurrence that it does not
			        -- repeat - which is true of the row and false of the event
			        -- the admin is looking at. series_id holds the anchor's id,
			        -- so the join is a self-join that resolves to the row itself
			        -- for an anchor and to its parent for every sibling.
			        e.series_id, a.recurrence_rule, a.recurrence_until::text,
			        p.address, p.name, p.name_source
			 FROM calendar_events e
			 LEFT JOIN calendar_events a ON a.id = e.series_id
			 LEFT JOIN calendar_places p ON p.id = e.place_id
			 WHERE e.date < (make_date($1, $2, 1) + interval '1 month')
			   AND COALESCE(e.end_date, e.date) >= make_date($1, $2, 1)
			 -- Within a day: all-day items first (birthdays, holidays), then
			 -- timed events in clock order - the order a person reads a day in.
			 ORDER BY e.date ASC, e.start_time ASC NULLS FIRST, e.created_at ASC`,
			year, month,
		)
		if err != nil {
			return nil, err
		}
		defer rows.Close()

		var events []model.CalendarEvent
		for rows.Next() {
			var e model.CalendarEvent
			var pAddress, pName, pSource *string
			if err := rows.Scan(&e.ID, &e.Date, &e.EndDate, &e.StartTime, &e.Title, &e.EventType, &e.Icon, &e.PrivateAddress, &e.AddressPublic, &e.PlaceID, &e.Color,
				&e.Notes, &e.AdminID, &e.CreatedAt, &e.UpdatedAt, &e.SourceLocale,
				&e.SeriesID, &e.RecurrenceRule, &e.RecurrenceUntil,
				&pAddress, &pName, &pSource); err != nil {
				return nil, err
			}
			e.Place = buildPlace(e.PlaceID, pAddress, pName, pSource)
			events = append(events, e)
		}
		if events == nil {
			events = []model.CalendarEvent{}
		}
		return events, rows.Err()
	}

	rows, err := r.pool.Query(ctx,
		// The CASE is the direction check, and it has to be per row: this month
		// may hold an English-authored event and a Vietnamese-authored one, and
		// the same viewer needs each served correctly. A row whose source_locale
		// already equals the viewer's locale is served straight from its own
		// column and never consults translations - which is what keeps an
		// all-English calendar viewed in English at zero join cost, exactly as
		// the pre-000013 fast path did.
		//
		// The inner COALESCE is the missing-translation fallback: showing the
		// source language beats showing nothing while the worker catches up.
		`SELECT e.id, e.date::text, e.end_date::text, to_char(e.start_time, 'HH24:MI'),
		        -- The three-way COALESCE is the series fallback. An occurrence
		        -- generated by a recurrence toggle has no translation of its own
		        -- (only the anchor is enqueued, which is what keeps forty
		        -- birthdays at forty review entries instead of a hundred and
		        -- twenty), so it reads its anchor's. A row that was later edited
		        -- on its own DOES get its own translation, and t_title coming
		        -- first is what makes that edit win over the series text.
		        CASE WHEN e.source_locale = $3 THEN e.title
		             ELSE COALESCE(t_title.translated_text, s_title.translated_text, e.title) END AS title,
		        e.event_type, e.icon, e.private_address, e.address_public, e.place_id, e.color,
		        CASE WHEN e.source_locale = $3 THEN e.notes
		             ELSE COALESCE(t_notes.translated_text, s_notes.translated_text, e.notes) END AS notes,
		        e.admin_id, e.created_at, e.updated_at,
		        -- machine_translated must also respect the direction, or a
		        -- Vietnamese-authored event would show the "AI translated" badge
		        -- to a Vietnamese reader who is looking at the human original.
		        -- The badge has to describe whichever row actually supplied the
		        -- text above, so each field asks about its own translation first
		        -- and falls through to the series one - the same precedence as
		        -- the COALESCEs, written out rather than nested so it stays
		        -- readable.
		        e.source_locale <> $3 AND (
		          COALESCE(CASE
		            WHEN t_title.id IS NOT NULL THEN t_title.is_ai_generated AND t_title.approved_by IS NULL
		            WHEN s_title.id IS NOT NULL THEN s_title.is_ai_generated AND s_title.approved_by IS NULL
		          END, false)
		          OR
		          COALESCE(CASE
		            WHEN t_notes.id IS NOT NULL THEN t_notes.is_ai_generated AND t_notes.approved_by IS NULL
		            WHEN s_notes.id IS NOT NULL THEN s_notes.is_ai_generated AND s_notes.approved_by IS NULL
		          END, false)
		        ) AS machine_translated,
		        -- The authored text, carried alongside the possibly-translated
		        -- title/notes above so the admin edit form always edits the
		        -- source. Free here: the row is already joined, these are just
		        -- two more columns off it. Stripped for non-admins in the handler.
		        e.title AS title_source,
		        e.notes AS notes_source,
		        e.source_locale,
		        -- See the raw branch above: the rule belongs to the series, and
		        -- only its anchor stores one.
		        e.series_id, a.recurrence_rule, a.recurrence_until::text,
		        -- The venue, joined rather than stored on the event, so renaming a
		        -- place updates every event at it at once. Never translated: an
		        -- address and a household's name are not prose, same rule that
		        -- keeps private_address out of the translation pipeline.
		        p.address, p.name, p.name_source
		 FROM calendar_events e
		 LEFT JOIN translations t_title
		   ON t_title.record_id = e.id AND t_title.field_name = 'title' AND t_title.locale = $3
		 LEFT JOIN translations t_notes
		   ON t_notes.record_id = e.id AND t_notes.field_name = 'notes' AND t_notes.locale = $3
		 -- The series anchor's translation, joined only for generated siblings.
		 -- The series_id <> id guard skips the anchor itself, whose own join
		 -- above already found the identical row; without it the planner would
		 -- do the same lookup twice for every anchor.
		 LEFT JOIN translations s_title
		   ON e.series_id IS NOT NULL AND e.series_id <> e.id
		  AND s_title.record_id = e.series_id AND s_title.field_name = 'title' AND s_title.locale = $3
		 LEFT JOIN translations s_notes
		   ON e.series_id IS NOT NULL AND e.series_id <> e.id
		  AND s_notes.record_id = e.series_id AND s_notes.field_name = 'notes' AND s_notes.locale = $3
		 LEFT JOIN calendar_events a ON a.id = e.series_id
		 LEFT JOIN calendar_places p ON p.id = e.place_id
		 WHERE e.date < (make_date($1, $2, 1) + interval '1 month')
		   AND COALESCE(e.end_date, e.date) >= make_date($1, $2, 1)
		 ORDER BY e.date ASC, e.start_time ASC NULLS FIRST, e.created_at ASC`,
		year, month, locale,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var events []model.CalendarEvent
	for rows.Next() {
		var (
			e       model.CalendarEvent
			machine bool
		)
		var pAddress, pName, pSource *string
		if err := rows.Scan(&e.ID, &e.Date, &e.EndDate, &e.StartTime, &e.Title, &e.EventType, &e.Icon, &e.PrivateAddress, &e.AddressPublic, &e.PlaceID, &e.Color,
			&e.Notes, &e.AdminID, &e.CreatedAt, &e.UpdatedAt, &machine, &e.TitleSource, &e.NotesSource, &e.SourceLocale,
			&e.SeriesID, &e.RecurrenceRule, &e.RecurrenceUntil,
			&pAddress, &pName, &pSource); err != nil {
			return nil, err
		}
		e.MachineTranslated = machine
		e.Place = buildPlace(e.PlaceID, pAddress, pName, pSource)
		events = append(events, e)
	}
	if events == nil {
		events = []model.CalendarEvent{}
	}
	return events, rows.Err()
}

// GetEventByID returns a single calendar event by its UUID. Used by the service
// to diff old vs new field values before enqueuing translation jobs - sending
// a no-op PATCH should not produce worker activity.
//
// Always returns the row's own stored text and its source_locale (no locale
// param, no translation join). The diff has to be against what is actually
// stored, in the language it is stored in - diffing against a translation would
// report a change on every edit and re-enqueue work forever.
func (r *CalendarRepository) GetEventByID(ctx context.Context, id string) (*model.CalendarEvent, error) {
	var e model.CalendarEvent
	err := r.pool.QueryRow(ctx,
		`SELECT id, date::text, end_date::text, to_char(start_time, 'HH24:MI'), title, event_type, icon, private_address, address_public, place_id, color, notes, admin_id, created_at, updated_at, source_locale,
		        series_id, recurrence_rule, recurrence_until::text
		 FROM calendar_events WHERE id = $1`,
		id,
	).Scan(&e.ID, &e.Date, &e.EndDate, &e.StartTime, &e.Title, &e.EventType, &e.Icon, &e.PrivateAddress, &e.AddressPublic, &e.PlaceID, &e.Color,
		&e.Notes, &e.AdminID, &e.CreatedAt, &e.UpdatedAt, &e.SourceLocale,
		&e.SeriesID, &e.RecurrenceRule, &e.RecurrenceUntil)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// GetMonthNote returns the freeform note for a given year+month, or nil if none
// exists. Served in `locale` when a translation exists, in the note's own
// source_locale otherwise. An empty locale returns raw stored text - see
// calendarRawRead, which is how UpsertMonthNote reads the prior note's language
// without a translation standing in for it.
func (r *CalendarRepository) GetMonthNote(ctx context.Context, year, month int, locale string) (*model.CalendarMonthNote, error) {
	if calendarRawRead(locale) {
		var n model.CalendarMonthNote
		err := r.pool.QueryRow(ctx,
			`SELECT id, year, month, content, admin_id, created_at, updated_at, source_locale
			 FROM calendar_month_notes WHERE year = $1 AND month = $2`,
			year, month,
		).Scan(&n.ID, &n.Year, &n.Month, &n.Content, &n.AdminID, &n.CreatedAt, &n.UpdatedAt, &n.SourceLocale)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &n, nil
	}

	var (
		n       model.CalendarMonthNote
		machine bool
	)
	err := r.pool.QueryRow(ctx,
		// Same per-row direction check as GetEventsByMonth - a note authored in
		// Vietnamese is served as-is to a Vietnamese reader and translated only
		// for an English one.
		`SELECT mn.id, mn.year, mn.month,
		        CASE WHEN mn.source_locale = $3 THEN mn.content
		             ELSE COALESCE(t.translated_text, mn.content) END AS content,
		        mn.admin_id, mn.created_at, mn.updated_at,
		        mn.source_locale <> $3 AND
		        COALESCE((t.id IS NOT NULL AND t.is_ai_generated AND t.approved_by IS NULL), false) AS machine_translated,
		        -- Authored source for the admin modal; see the same pattern in
		        -- GetEventsByMonth. Stripped for non-admins.
		        mn.content AS content_source,
		        mn.source_locale
		 FROM calendar_month_notes mn
		 LEFT JOIN translations t
		   ON t.record_id = mn.id AND t.field_name = 'content' AND t.locale = $3
		 WHERE mn.year = $1 AND mn.month = $2`,
		year, month, locale,
	).Scan(&n.ID, &n.Year, &n.Month, &n.Content, &n.AdminID, &n.CreatedAt, &n.UpdatedAt,
		&machine, &n.ContentSource, &n.SourceLocale)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	n.MachineTranslated = machine
	return &n, nil
}

// GetYearContent returns the theme and memory verse for a year, or nil if none
// exists. Same locale rules as GetMonthNote, and the same reason for one join
// per field: each is translated and approved independently in the review panel,
// so an admin can approve the theme while the reference is still pending.
//
// machine_translated is one flag across the three fields because the card below
// it carries one badge. Flagging the card is the honest claim when any part of
// what it shows is unapproved AI output.
func (r *CalendarRepository) GetYearContent(ctx context.Context, year int, locale string) (*model.CalendarYearContent, error) {
	if calendarRawRead(locale) {
		var c model.CalendarYearContent
		err := r.pool.QueryRow(ctx,
			`SELECT id, year, theme, verse_text, verse_reference, admin_id,
			        created_at, updated_at, source_locale
			 FROM calendar_year_content WHERE year = $1`,
			year,
		).Scan(&c.ID, &c.Year, &c.Theme, &c.VerseText, &c.VerseReference, &c.AdminID,
			&c.CreatedAt, &c.UpdatedAt, &c.SourceLocale)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return &c, nil
	}

	var (
		c       model.CalendarYearContent
		machine bool
	)
	err := r.pool.QueryRow(ctx,
		`SELECT yc.id, yc.year,
		        CASE WHEN yc.source_locale = $2 THEN yc.theme
		             ELSE COALESCE(tt.translated_text, yc.theme) END AS theme,
		        CASE WHEN yc.source_locale = $2 THEN yc.verse_text
		             ELSE COALESCE(tv.translated_text, yc.verse_text) END AS verse_text,
		        CASE WHEN yc.source_locale = $2 THEN yc.verse_reference
		             ELSE COALESCE(tr.translated_text, yc.verse_reference) END AS verse_reference,
		        yc.admin_id, yc.created_at, yc.updated_at,
		        yc.source_locale <> $2 AND (
		          COALESCE((tt.id IS NOT NULL AND tt.is_ai_generated AND tt.approved_by IS NULL), false) OR
		          COALESCE((tv.id IS NOT NULL AND tv.is_ai_generated AND tv.approved_by IS NULL), false) OR
		          COALESCE((tr.id IS NOT NULL AND tr.is_ai_generated AND tr.approved_by IS NULL), false)
		        ) AS machine_translated,
		        yc.theme AS theme_source,
		        yc.verse_text AS verse_text_source,
		        yc.verse_reference AS verse_reference_source,
		        -- The verse's other-language wording, for the admin form. Joined
		        -- on "not the content's own language" rather than a passed-in
		        -- locale because which locale that is depends on the row being
		        -- read. Only two locales exist and (record, field, locale) is
		        -- unique, so this matches at most one row.
		        ta.translated_text AS verse_text_alt,
		        yc.source_locale
		 FROM calendar_year_content yc
		 LEFT JOIN translations tt
		   ON tt.record_id = yc.id AND tt.field_name = 'theme' AND tt.locale = $2
		 LEFT JOIN translations tv
		   ON tv.record_id = yc.id AND tv.field_name = 'verse_text' AND tv.locale = $2
		 LEFT JOIN translations tr
		   ON tr.record_id = yc.id AND tr.field_name = 'verse_reference' AND tr.locale = $2
		 LEFT JOIN translations ta
		   ON ta.record_id = yc.id AND ta.field_name = 'verse_text' AND ta.locale <> yc.source_locale
		 WHERE yc.year = $1`,
		year, locale,
	).Scan(&c.ID, &c.Year, &c.Theme, &c.VerseText, &c.VerseReference, &c.AdminID,
		&c.CreatedAt, &c.UpdatedAt, &machine,
		&c.ThemeSource, &c.VerseTextSource, &c.VerseReferenceSource, &c.VerseTextAlt,
		&c.SourceLocale)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	c.MachineTranslated = machine
	return &c, nil
}

// UpsertYearContent inserts or updates a year's theme and memory verse.
//
// All three fields are written together because they are one form and one save:
// a partial upsert would let a save that only changed the theme silently
// resurrect a verse the admin had cleared in the same edit.
func (r *CalendarRepository) UpsertYearContent(ctx context.Context, year int, fields model.UpsertYearContentRequest, adminID *string, sourceLocale string) (*model.CalendarYearContent, error) {
	var c model.CalendarYearContent
	err := r.pool.QueryRow(ctx,
		`INSERT INTO calendar_year_content
		   (year, theme, verse_text, verse_reference, admin_id, source_locale)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (year) DO UPDATE
		   SET theme           = EXCLUDED.theme,
		       verse_text      = EXCLUDED.verse_text,
		       verse_reference = EXCLUDED.verse_reference,
		       admin_id        = EXCLUDED.admin_id,
		       source_locale   = EXCLUDED.source_locale,
		       updated_at      = now()
		 RETURNING id, year, theme, verse_text, verse_reference, admin_id,
		           created_at, updated_at, source_locale`,
		year, fields.Theme, fields.VerseText, fields.VerseReference, adminID, sourceLocale,
	).Scan(&c.ID, &c.Year, &c.Theme, &c.VerseText, &c.VerseReference, &c.AdminID,
		&c.CreatedAt, &c.UpdatedAt, &c.SourceLocale)
	if err != nil {
		return nil, err
	}
	return &c, nil
}

// UpsertHumanTranslation files a translation a PERSON wrote, already approved.
//
// The worker is the only other writer into this table, and everything it writes
// arrives as is_ai_generated = true awaiting review. This is the opposite case:
// the memory verse is never sent to the model, so its Vietnamese wording comes
// from the admin typing the published Bản Truyền Thống text. Marking it
// is_ai_generated = false with an approver set means the read path serves it
// exactly like an approved AI translation, but the "Bản dịch tự động" badge
// stays off and the review panel never lists it - both correct, because no
// machine was involved and there is nothing for a reviewer to check.
//
// source_hash is the hash of the source text at the time of writing, the same
// column the worker fills, so a later change to the source is still detectable.
func (r *CalendarRepository) UpsertHumanTranslation(
	ctx context.Context,
	tableName, recordID, fieldName, locale, sourceText, translatedText, approverID string,
) error {
	sum := sha256.Sum256([]byte(sourceText))
	_, err := r.pool.Exec(ctx,
		`INSERT INTO translations
		   (table_name, record_id, field_name, locale, source_hash, source_text,
		    translated_text, is_ai_generated, approved_by, approved_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, false, $8, now())
		 ON CONFLICT (record_id, field_name, locale) DO UPDATE
		   SET source_hash     = EXCLUDED.source_hash,
		       source_text     = EXCLUDED.source_text,
		       translated_text = EXCLUDED.translated_text,
		       is_ai_generated = false,
		       approved_by     = EXCLUDED.approved_by,
		       approved_at     = now(),
		       updated_at      = now()`,
		tableName, recordID, fieldName, locale, hex.EncodeToString(sum[:]), sourceText,
		translatedText, approverID,
	)
	if err != nil {
		return fmt.Errorf("upsert human translation %s/%s/%s: %w", recordID, fieldName, locale, err)
	}
	return nil
}

// DeleteTranslationForField removes one field's translation in one locale.
//
// Narrower than DeleteTranslationsForLocale on purpose: clearing the alternate
// verse must not disturb the theme's or the note's translations, which live in
// the same locale on the same record.
func (r *CalendarRepository) DeleteTranslationForField(ctx context.Context, recordID, fieldName, locale string) error {
	_, err := r.pool.Exec(ctx,
		`DELETE FROM translations WHERE record_id = $1 AND field_name = $2 AND locale = $3`,
		recordID, fieldName, locale,
	)
	if err != nil {
		return fmt.Errorf("delete translation %s/%s/%s: %w", recordID, fieldName, locale, err)
	}
	return nil
}

// DeleteTranslationsForLocale removes a record's translations for one locale.
//
// Needed because source_locale can flip. An event authored in English has a
// locale='vi' translation row; rewrite it in Vietnamese and it now needs a
// locale='en' row instead, while that old locale='vi' row describes a language
// the record is now written in natively. Left alone it would sit in the review
// queue forever as pending Vietnamese work for a Vietnamese record - the reviewer
// would see the same text on both sides of the diff.
//
// Deletes regardless of approval status, unlike DeleteUnapproved: a human-approved
// Vietnamese translation of text that is now itself Vietnamese is not a reviewer
// edit worth protecting, it is a leftover.
func (r *CalendarRepository) DeleteTranslationsForLocale(ctx context.Context, recordID, locale string) error {
	_, err := r.pool.Exec(ctx,
		`DELETE FROM translations WHERE record_id = $1 AND locale = $2`,
		recordID, locale,
	)
	if err != nil {
		return fmt.Errorf("delete translations for %s/%s: %w", recordID, locale, err)
	}
	return nil
}

// InsertEvent creates a new calendar event and populates generated fields.
func (r *CalendarRepository) InsertEvent(ctx context.Context, e *model.CalendarEvent) error {
	return r.pool.QueryRow(ctx,
		// source_locale is resolved by the service (explicit admin choice, else
		// detection) before this runs, so it is written directly rather than
		// defaulted - relying on the column default here would silently file every
		// Vietnamese-authored event as English.
		// NULLIF turns an empty start_time into NULL (all day), so "" and nil
		// mean the same thing at the database whichever one the service passes.
		`INSERT INTO calendar_events (date, end_date, title, event_type, icon, private_address, address_public, place_id, color, notes, admin_id, source_locale, start_time)
		 VALUES ($1::date, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULLIF($13, '')::time)
		 RETURNING id, created_at, updated_at`,
		e.Date, e.EndDate, e.Title, e.EventType, e.Icon, e.PrivateAddress, e.AddressPublic, e.PlaceID, e.Color, e.Notes, e.AdminID, e.SourceLocale,
		e.StartTime,
	).Scan(&e.ID, &e.CreatedAt, &e.UpdatedAt)
}

// UpdateEvent applies partial updates to a calendar event. Only non-nil fields
// are changed.
//
// sourceLocale is an explicit parameter rather than read off req because the
// service resolves it (explicit admin choice, else re-detection, else the value
// already stored) and the repository should not re-litigate that decision. It is
// always a concrete value, so it is written unconditionally.
//
// placeID is an explicit parameter for the same reason - the service resolves
// the address to a venue (and may have created one) before this runs. Unlike
// sourceLocale it is guarded by the SAME boolean as private_address, because the
// two are one fact: if this PATCH did not submit an address, it must not touch
// which place the event belongs to either.
func (r *CalendarRepository) UpdateEvent(ctx context.Context, id string, req *model.UpdateCalendarEventRequest, sourceLocale string, placeID *string) (*model.CalendarEvent, error) {
	row := r.pool.QueryRow(ctx,
		// end_date is written directly (not COALESCE-guarded like the other
		// fields) so an edit can both set a span AND clear one back to a single
		// day. The EventModal always submits the full event (end_date present as
		// a date or null), so a partial PATCH never accidentally wipes it.
		`UPDATE calendar_events SET
		   date            = COALESCE($2::date,                  date),
		   end_date        = $3::date,
		   title           = COALESCE($4,                        title),
		   -- text, not calendar_event_type: migration 000012 converted this
		   -- column off the enum so admins can create types at runtime.
		   event_type      = COALESCE($5::text,                  event_type),
		   icon            = COALESCE($6,                        icon),
		   private_address = CASE WHEN $7::boolean THEN $8 ELSE private_address END,
		   -- Same guard as private_address above, deliberately sharing $7: the
		   -- place is derived from the address, so an edit that leaves the
		   -- address alone must leave the venue alone too. Writing this
		   -- unconditionally would blank place_id on every date-only PATCH.
		   place_id        = CASE WHEN $7::boolean THEN $14::uuid ELSE place_id END,
		   color           = COALESCE($9,                        color),
		   notes           = CASE WHEN $10::boolean THEN $11 ELSE notes END,
		   address_public  = $12,
		   source_locale   = $13,
		   -- Presence-guarded like notes: nil leaves the time alone, "" clears
		   -- it to all day. An update that never mentions the time cannot
		   -- wipe it.
		   start_time      = CASE WHEN $15::boolean THEN NULLIF($16, '')::time ELSE start_time END,
		   updated_at      = now()
		 WHERE id = $1
		 RETURNING id, date::text, end_date::text, to_char(start_time, 'HH24:MI'), title, event_type, icon, private_address, address_public, place_id, color, notes, admin_id, created_at, updated_at, source_locale`,
		id, req.Date, req.EndDate, req.Title, req.EventType, req.Icon,
		req.PrivateAddress != nil, req.PrivateAddress,
		req.Color, req.Notes != nil, req.Notes,
		req.AddressPublic, sourceLocale, placeID,
		req.StartTime != nil, req.StartTime,
	)
	var e model.CalendarEvent
	err := row.Scan(&e.ID, &e.Date, &e.EndDate, &e.StartTime, &e.Title, &e.EventType, &e.Icon, &e.PrivateAddress, &e.AddressPublic, &e.PlaceID, &e.Color,
		&e.Notes, &e.AdminID, &e.CreatedAt, &e.UpdatedAt, &e.SourceLocale)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// DeleteEvent removes a calendar event by id. Returns ErrNotFound if no row was deleted.
func (r *CalendarRepository) DeleteEvent(ctx context.Context, id string) error {
	tag, err := r.pool.Exec(ctx, `DELETE FROM calendar_events WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return model.ErrNotFound
	}
	return nil
}

// InsertSeries writes a whole recurring series in one transaction: the anchor
// occurrence first, then every later occurrence generated from it.
//
// The anchor's id and series_id are the SAME value, which is what makes
// "series_id = id" the test for "is this the anchor" and lets the rule be
// stored once instead of copied onto every sibling. Getting both from one
// gen_random_uuid() in a CTE avoids the alternative - insert, read the id back,
// then UPDATE the row to point at itself - which is two writes and a window in
// which the row exists without belonging to its own series.
//
// It also keeps translations.record_id pointing at a real calendar_events row.
// That is not cosmetic: repository/translation.go sweeps translations whose
// parent id no longer exists, so a series_id that matched no row would make
// every recurring event's translation look like an orphan.
//
// laterDates carries every occurrence after the anchor, already computed by the
// service - date arithmetic is a decision (what a February 29 birthday does in
// an ordinary year) and decisions belong in service/, not here.
//
// The transaction is the point: a half-written series is worse than no series,
// because the admin sees some of their birthdays and has no way to tell which
// are missing.
func (r *CalendarRepository) InsertSeries(ctx context.Context, e *model.CalendarEvent, laterDates []string) error {
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin series tx: %w", err)
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op once Commit has run

	if err := tx.QueryRow(ctx,
		`WITH new_id AS (SELECT gen_random_uuid() AS id)
		 INSERT INTO calendar_events
		   (id, series_id, date, title, event_type, icon, private_address, address_public, place_id, color, notes, admin_id, source_locale, recurrence_rule, recurrence_until, start_time)
		 SELECT n.id, n.id, $1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::date, NULLIF($14, '')::time
		 FROM new_id n
		 RETURNING id, created_at, updated_at`,
		e.Date, e.Title, e.EventType, e.Icon, e.PrivateAddress, e.AddressPublic, e.PlaceID, e.Color, e.Notes, e.AdminID, e.SourceLocale,
		e.RecurrenceRule, e.RecurrenceUntil, e.StartTime,
	).Scan(&e.ID, &e.CreatedAt, &e.UpdatedAt); err != nil {
		return fmt.Errorf("insert series anchor: %w", err)
	}
	e.SeriesID = &e.ID

	// Siblings carry no rule and no until - only the anchor does, which the
	// calendar_events_recurrence_shape constraint enforces. One statement for
	// all of them rather than a loop of inserts: three years of weekly bible
	// study is 156 rows, and 156 round trips to Supabase is a visibly slow save.
	if len(laterDates) > 0 {
		if _, err := tx.Exec(ctx,
			`INSERT INTO calendar_events
			   (series_id, date, title, event_type, icon, private_address, address_public, place_id, color, notes, admin_id, source_locale, start_time)
			 SELECT $1::uuid, d::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULLIF($13, '')::time
			 FROM unnest($12::text[]) AS d`,
			e.ID, e.Title, e.EventType, e.Icon, e.PrivateAddress, e.AddressPublic, e.PlaceID, e.Color, e.Notes, e.AdminID, e.SourceLocale,
			laterDates, e.StartTime,
		); err != nil {
			return fmt.Errorf("insert series occurrences: %w", err)
		}
	}

	return tx.Commit(ctx)
}

// seriesUpdateSQL is the scoped sibling of UpdateEvent's statement. The field
// list is deliberately SHORTER: date and end_date are absent, because "apply to
// the whole series" can only sensibly mean the descriptive fields. Moving every
// occurrence to one date would collapse the series onto a single day, which is
// never what an admin picking "all events" is asking for - if they want to move
// one occurrence they pick "this event" and go through UpdateEvent.
//
// The %s is the date predicate, which is how "this and following" differs from
// "all": the former restricts to occurrences on or after the one that was
// clicked, so the past stays a record of what actually happened.
const seriesUpdateSQL = `UPDATE calendar_events SET
	   title           = COALESCE($2,       title),
	   event_type      = COALESCE($3::text, event_type),
	   icon            = COALESCE($4,       icon),
	   private_address = CASE WHEN $5::boolean THEN $6 ELSE private_address END,
	   place_id        = CASE WHEN $5::boolean THEN $10::uuid ELSE place_id END,
	   color           = COALESCE($7,       color),
	   notes           = CASE WHEN $8::boolean THEN $9 ELSE notes END,
	   address_public  = $11,
	   source_locale   = $12,
	   -- The time IS descriptive, unlike the date: moving bible study from 7:00
	   -- to 7:30 for "this and following" is exactly what a scoped edit is for.
	   start_time      = CASE WHEN $13::boolean THEN NULLIF($14, '')::time ELSE start_time END,
	   updated_at      = now()
	 WHERE series_id = $1::uuid %s`

// UpdateBySeries applies a descriptive edit to every occurrence in a series, or
// to every occurrence from a given date onward when fromDate is non-nil.
// Returns how many rows changed so the caller can tell the admin.
func (r *CalendarRepository) UpdateBySeries(ctx context.Context, seriesID string, fromDate *string, req *model.UpdateCalendarEventRequest, sourceLocale string, placeID *string) (int64, error) {
	args := []any{
		seriesID, req.Title, req.EventType, req.Icon,
		req.PrivateAddress != nil, req.PrivateAddress,
		req.Color, req.Notes != nil, req.Notes,
		placeID, req.AddressPublic, sourceLocale,
		req.StartTime != nil, req.StartTime,
	}
	predicate := ""
	if fromDate != nil {
		predicate = "AND date >= $15::date"
		args = append(args, *fromDate)
	}
	tag, err := r.pool.Exec(ctx, fmt.Sprintf(seriesUpdateSQL, predicate), args...)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// DeleteBySeries removes every occurrence in a series, or every occurrence from
// a given date onward when fromDate is non-nil.
//
// Deleting the anchor is allowed and does not orphan the rest: series_id is
// deliberately not a foreign key, so the siblings keep their grouping and keep
// resolving their translation through the anchor's id, which the orphan sweep
// in repository/translation.go now recognizes as still-in-use.
func (r *CalendarRepository) DeleteBySeries(ctx context.Context, seriesID string, fromDate *string) (int64, error) {
	query := `DELETE FROM calendar_events WHERE series_id = $1::uuid`
	args := []any{seriesID}
	if fromDate != nil {
		query += ` AND date >= $2::date`
		args = append(args, *fromDate)
	}
	tag, err := r.pool.Exec(ctx, query, args...)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// ListSeries returns one summary row per recurring series, furthest-out last
// occurrence first, so the admin panel can show which are about to run dry.
//
// The JOIN is the table onto itself: the anchor carries the rule, its members
// carry the dates. Cheap because the anchor set is tiny and
// idx_calendar_events_series_anchor exists precisely to keep it that way.
func (r *CalendarRepository) ListSeries(ctx context.Context) ([]model.CalendarSeries, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT a.id, a.title, a.recurrence_rule, a.recurrence_until::text,
		        MAX(o.date)::text, COUNT(o.id)
		 FROM calendar_events a
		 JOIN calendar_events o ON o.series_id = a.id
		 WHERE a.recurrence_rule IS NOT NULL
		 GROUP BY a.id, a.title, a.recurrence_rule, a.recurrence_until
		 ORDER BY MAX(o.date) ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []model.CalendarSeries
	for rows.Next() {
		var s model.CalendarSeries
		if err := rows.Scan(&s.ID, &s.Title, &s.Rule, &s.Until, &s.LastDate, &s.Count); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	if out == nil {
		out = []model.CalendarSeries{}
	}
	return out, rows.Err()
}

// AppendOccurrences adds more rows to an existing series, copying the anchor's
// descriptive fields so an extension looks exactly like the occurrences it
// follows - including any rename the series has had since it was created.
//
// The new rows carry no translation of their own and resolve through the
// anchor, the same as every occurrence written at create time.
func (r *CalendarRepository) AppendOccurrences(ctx context.Context, seriesID string, dates []string) (int64, error) {
	if len(dates) == 0 {
		return 0, nil
	}
	tag, err := r.pool.Exec(ctx,
		`INSERT INTO calendar_events
		   (series_id, date, title, event_type, icon, private_address, address_public, place_id, color, notes, admin_id, source_locale, start_time)
		 SELECT a.id, d::date, a.title, a.event_type, a.icon, a.private_address, a.address_public, a.place_id, a.color, a.notes, a.admin_id, a.source_locale, a.start_time
		 FROM calendar_events a, unnest($2::text[]) AS d
		 WHERE a.id = $1::uuid`,
		seriesID, dates)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// DeleteGeneratedOccurrences removes every row in a series EXCEPT its anchor.
//
// Used when an admin changes how a series repeats: the old dates are wrong
// under the new rule, so they go and are regenerated. The anchor survives
// because it is the series' start date and its identity - it owns the rule, the
// translation every sibling resolves through, and the id the whole series is
// grouped by. Deleting and re-inserting it would orphan the translation and
// hand the series a new id for no reason.
//
// This does destroy occurrences that were edited individually, which is the
// already-accepted trade-off for a series-wide change, stated openly in the
// modal before the admin confirms.
func (r *CalendarRepository) DeleteGeneratedOccurrences(ctx context.Context, seriesID string) (int64, error) {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM calendar_events WHERE series_id = $1::uuid AND id <> $1::uuid`, seriesID)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// DeleteFutureOccurrences removes occurrences of a series that have not
// happened yet, leaving the anchor and everything already past.
//
// The past is never touched. Those dates are a record of what the church
// actually did - a birthday that was celebrated, a study that met - and an
// admin turning off a repeat is saying something about the future, not asking
// for history to be rewritten.
//
// The anchor survives regardless of its date: it is the row the admin is
// editing and it owns the translation the rest of the series resolved through.
func (r *CalendarRepository) DeleteFutureOccurrences(ctx context.Context, seriesID string) (int64, error) {
	tag, err := r.pool.Exec(ctx,
		`DELETE FROM calendar_events
		  WHERE series_id = $1::uuid AND id <> $1::uuid AND date > CURRENT_DATE`, seriesID)
	if err != nil {
		return 0, err
	}
	return tag.RowsAffected(), nil
}

// SetSeriesRule rewrites the rule on a series anchor. Passing nil for both
// clears the recurrence entirely, which stops future generation while leaving
// every occurrence already on the calendar exactly where it is.
func (r *CalendarRepository) SetSeriesRule(ctx context.Context, anchorID string, rule, until *string) error {
	_, err := r.pool.Exec(ctx,
		`UPDATE calendar_events
		    SET recurrence_rule = $2, recurrence_until = $3::date, updated_at = now()
		  WHERE id = $1::uuid`,
		anchorID, rule, until)
	if err != nil {
		return fmt.Errorf("set series rule: %w", err)
	}
	return nil
}

// DeleteOccurrenceTranslations removes the translations belonging to
// individual occurrences of a series, leaving the anchor's own rows alone.
//
// This is the other half of the series-wide edit, and without it a rename is
// only half applied. An occurrence that was once edited on its own owns a
// translation, and the read path prefers a row's own translation over its
// anchor's - correctly, since that is what makes a single-occurrence edit show
// up in both languages. But after the SERIES text has been rewritten, that
// preference is exactly wrong: the occurrence would keep showing its stale
// Vietnamese under the series' new English. Deleting the diverged rows drops
// those occurrences back onto the anchor's fresh translation.
//
// This is the translation half of an already-accepted trade-off: a series-wide
// edit overwrites occurrences that were hand-edited. The display half was
// decided openly; this half follows from it.
func (r *CalendarRepository) DeleteOccurrenceTranslations(ctx context.Context, seriesID string, fromDate *string) error {
	query := `DELETE FROM translations
	          WHERE table_name = 'calendar_events'
	            AND record_id IN (
	              SELECT id FROM calendar_events
	              WHERE series_id = $1::uuid AND id <> $1::uuid`
	args := []any{seriesID}
	if fromDate != nil {
		query += ` AND date >= $2::date`
		args = append(args, *fromDate)
	}
	query += `)`
	_, err := r.pool.Exec(ctx, query, args...)
	if err != nil {
		return fmt.Errorf("delete occurrence translations for series %s: %w", seriesID, err)
	}
	return nil
}

// buildPlace assembles the joined venue columns into a CalendarPlace, or nil
// when the event has no place.
//
// Both month-read paths LEFT JOIN calendar_places, so every column comes back
// nullable and the nil check has to be on the join succeeding, not on the FK
// alone - a place_id pointing at a row that is somehow gone must produce no
// place rather than a half-built one with an empty name.
func buildPlace(placeID, address, name, nameSource *string) *model.CalendarPlace {
	if placeID == nil || address == nil || name == nil {
		return nil
	}
	p := &model.CalendarPlace{ID: *placeID, Address: *address, Name: *name}
	if nameSource != nil {
		p.NameSource = *nameSource
	}
	return p
}

// --- Places (the venue registry behind the Locations strip) ---

// placeColumns is the one place the column list lives, so the three queries
// below cannot drift apart. address_key is deliberately absent: it is a matching
// detail that never leaves this package.
const placeColumns = `id, address, name, name_source, created_at, updated_at`

// GetPlaceByKey looks up a venue by its normalized address. Returns ErrNotFound
// when this address has never been seen.
//
// This is the hot path and the reason the places table exists: every event at an
// already-known address resolves through a single primary-key-ish lookup and
// never reaches the model.
func (r *CalendarRepository) GetPlaceByKey(ctx context.Context, addressKey string) (*model.CalendarPlace, error) {
	var p model.CalendarPlace
	err := r.pool.QueryRow(ctx,
		`SELECT `+placeColumns+` FROM calendar_places WHERE address_key = $1`,
		addressKey,
	).Scan(&p.ID, &p.Address, &p.Name, &p.NameSource, &p.CreatedAt, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// GetPlaceByID looks up a venue by its primary key. Used on the write path to
// expand the place onto a create/update response, so the API shape of an event
// is the same whether it came from a month read or a PATCH.
func (r *CalendarRepository) GetPlaceByID(ctx context.Context, id string) (*model.CalendarPlace, error) {
	var p model.CalendarPlace
	err := r.pool.QueryRow(ctx,
		`SELECT `+placeColumns+` FROM calendar_places WHERE id = $1`, id,
	).Scan(&p.ID, &p.Address, &p.Name, &p.NameSource, &p.CreatedAt, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// CreatePlaceIfAbsent inserts a venue keyed by addressKey. The bool reports
// whether this call actually created the row.
//
// False means a concurrent request won the race and already owns this address;
// the caller re-reads rather than treating it as an error. That distinction is
// what stops two events saved at the same moment from both asking the model to
// name one address - the loser of the race simply adopts the winner's place.
//
// ON CONFLICT DO NOTHING rather than DO UPDATE: an existing place's name and
// address belong to whoever wrote them (possibly an admin), and a later event
// mentioning the same address is not a reason to overwrite either.
func (r *CalendarRepository) CreatePlaceIfAbsent(ctx context.Context, addressKey, address, name string) (*model.CalendarPlace, bool, error) {
	var p model.CalendarPlace
	err := r.pool.QueryRow(ctx,
		`INSERT INTO calendar_places (address_key, address, name)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (address_key) DO NOTHING
		 RETURNING `+placeColumns,
		addressKey, address, name,
	).Scan(&p.ID, &p.Address, &p.Name, &p.NameSource, &p.CreatedAt, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return &p, true, nil
}

// UpdatePlaceNameFromAI stores a model-derived name, but only over a name the
// model itself wrote.
//
// The `name_source = 'ai'` predicate is the whole point: an admin who renames a
// place has made a decision, and a naming call still in flight from another
// event must not quietly undo it. A no-op update is a success, not an error -
// "the admin already named it" is the expected outcome, not a failure.
func (r *CalendarRepository) UpdatePlaceNameFromAI(ctx context.Context, id, name string) error {
	_, err := r.pool.Exec(ctx,
		`UPDATE calendar_places
		    SET name = $2, updated_at = now()
		  WHERE id = $1 AND name_source = $3`,
		id, name, model.PlaceNameSourceAI,
	)
	return err
}

// RenamePlace stores an admin's label and pins it against the model.
//
// Setting name_source = 'admin' is the point of this query, not a side effect:
// it is what makes UpdatePlaceNameFromAI skip this row forever after, so a
// naming call still in flight for another event cannot undo the correction. It
// is deliberately unconditional - an admin may rewrite another admin's label,
// and only the model is locked out.
//
// The address is not editable here. It is the place's identity (address_key is
// derived from it), so changing it would silently redefine which events belong
// to this venue; fixing a mistyped address is an edit to the EVENT, which
// re-resolves it to the correct place.
func (r *CalendarRepository) RenamePlace(ctx context.Context, id, name string) (*model.CalendarPlace, error) {
	var p model.CalendarPlace
	err := r.pool.QueryRow(ctx,
		`UPDATE calendar_places
		    SET name = $2, name_source = $3, updated_at = now()
		  WHERE id = $1
		  RETURNING `+placeColumns,
		id, name, model.PlaceNameSourceAdmin,
	).Scan(&p.ID, &p.Address, &p.Name, &p.NameSource, &p.CreatedAt, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// ListPlaceNames returns the venue names already in use, most-used first. Fed to
// the model as context so a new place is named consistently with the vocabulary
// the church already reads ("Church", not "Main St Building").
func (r *CalendarRepository) ListPlaceNames(ctx context.Context) ([]string, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT p.name
		   FROM calendar_places p
		   LEFT JOIN calendar_events e ON e.place_id = p.id
		  GROUP BY p.id, p.name
		  ORDER BY count(e.id) DESC, p.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	names := []string{}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		names = append(names, n)
	}
	return names, rows.Err()
}

// ListPlaces returns every venue with how many events use it. Backs the
// admin-only places endpoint (the event form's suggestions), so the ordering is
// "what you most likely want" rather than alphabetical.
func (r *CalendarRepository) ListPlaces(ctx context.Context) ([]model.CalendarPlace, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT p.id, p.address, p.name, p.name_source, p.created_at, p.updated_at, count(e.id) AS event_count
		   FROM calendar_places p
		   LEFT JOIN calendar_events e ON e.place_id = p.id
		  GROUP BY p.id
		  ORDER BY count(e.id) DESC, p.name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	places := []model.CalendarPlace{}
	for rows.Next() {
		var p model.CalendarPlace
		if err := rows.Scan(&p.ID, &p.Address, &p.Name, &p.NameSource,
			&p.CreatedAt, &p.UpdatedAt, &p.EventCount); err != nil {
			return nil, err
		}
		places = append(places, p)
	}
	return places, rows.Err()
}

// --- Event types (the admin-managed category vocabulary) ---

// ListEventTypes returns every event type, built-ins first in their curated
// order and admin-created ones after. Ordering lives in SQL rather than in the
// frontend so the chip row reads the same for every admin.
func (r *CalendarRepository) ListEventTypes(ctx context.Context) ([]model.CalendarEventTypeDef, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT slug, label, default_icon, default_color, is_builtin, sort_order, admin_id, created_at, updated_at
		 FROM calendar_event_types
		 ORDER BY sort_order, label`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	types := []model.CalendarEventTypeDef{}
	for rows.Next() {
		var t model.CalendarEventTypeDef
		if err := rows.Scan(&t.Slug, &t.Label, &t.DefaultIcon, &t.DefaultColor, &t.IsBuiltin,
			&t.SortOrder, &t.AdminID, &t.CreatedAt, &t.UpdatedAt); err != nil {
			return nil, err
		}
		types = append(types, t)
	}
	return types, rows.Err()
}

// GetEventType returns one type by slug, or ErrNotFound.
func (r *CalendarRepository) GetEventType(ctx context.Context, slug string) (*model.CalendarEventTypeDef, error) {
	var t model.CalendarEventTypeDef
	err := r.pool.QueryRow(ctx,
		`SELECT slug, label, default_icon, default_color, is_builtin, sort_order, admin_id, created_at, updated_at
		 FROM calendar_event_types WHERE slug = $1`, slug,
	).Scan(&t.Slug, &t.Label, &t.DefaultIcon, &t.DefaultColor, &t.IsBuiltin,
		&t.SortOrder, &t.AdminID, &t.CreatedAt, &t.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, model.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// EventTypeExists answers the question the model validator can no longer
// answer on its own, now that the vocabulary lives in the database.
func (r *CalendarRepository) EventTypeExists(ctx context.Context, slug string) (bool, error) {
	var exists bool
	err := r.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM calendar_event_types WHERE slug = $1)`, slug,
	).Scan(&exists)
	return exists, err
}

// CreateEventType inserts a new admin-created type. On slug conflict it returns
// the row that already exists rather than erroring - two admins typing the same
// label the same week should converge on one type, not see a failure. Admin
// creations sort after the built-ins.
func (r *CalendarRepository) CreateEventType(ctx context.Context, t model.CalendarEventTypeDef) (*model.CalendarEventTypeDef, error) {
	var out model.CalendarEventTypeDef
	err := r.pool.QueryRow(ctx,
		`INSERT INTO calendar_event_types (slug, label, default_icon, default_color, is_builtin, sort_order, admin_id)
		 VALUES ($1, $2, $3, $4, false, 100, $5)
		 ON CONFLICT (slug) DO UPDATE SET slug = calendar_event_types.slug
		 RETURNING slug, label, default_icon, default_color, is_builtin, sort_order, admin_id, created_at, updated_at`,
		t.Slug, t.Label, t.DefaultIcon, t.DefaultColor, t.AdminID,
	).Scan(&out.Slug, &out.Label, &out.DefaultIcon, &out.DefaultColor, &out.IsBuiltin,
		&out.SortOrder, &out.AdminID, &out.CreatedAt, &out.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// --- Palette colors (the shared custom swatch grid) ---

// ListPaletteColors returns the saved custom swatches in picker order.
func (r *CalendarRepository) ListPaletteColors(ctx context.Context) ([]model.PaletteColor, error) {
	rows, err := r.pool.Query(ctx,
		`SELECT id, hex, sort_order, admin_id, created_at
		 FROM calendar_palette_colors
		 ORDER BY sort_order, created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	colors := []model.PaletteColor{}
	for rows.Next() {
		var c model.PaletteColor
		if err := rows.Scan(&c.ID, &c.Hex, &c.SortOrder, &c.AdminID, &c.CreatedAt); err != nil {
			return nil, err
		}
		colors = append(colors, c)
	}
	return colors, rows.Err()
}

// CreatePaletteColor saves a swatch to the shared palette. Adding a color that
// is already saved returns the existing row, so the "add to palette" button is
// idempotent and never surfaces a duplicate-key error to an admin.
func (r *CalendarRepository) CreatePaletteColor(ctx context.Context, hex string, adminID *string) (*model.PaletteColor, error) {
	var c model.PaletteColor
	err := r.pool.QueryRow(ctx,
		`INSERT INTO calendar_palette_colors (hex, admin_id)
		 VALUES ($1, $2)
		 ON CONFLICT (hex) DO UPDATE SET hex = calendar_palette_colors.hex
		 RETURNING id, hex, sort_order, admin_id, created_at`,
		hex, adminID,
	).Scan(&c.ID, &c.Hex, &c.SortOrder, &c.AdminID, &c.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &c, nil
}

// DeletePaletteColor removes a saved swatch. Events already using that hex keep
// it - the color is copied onto the event, not referenced - so removing a
// swatch only shrinks the picker and never repaints the calendar.
func (r *CalendarRepository) DeletePaletteColor(ctx context.Context, id string) error {
	tag, err := r.pool.Exec(ctx, `DELETE FROM calendar_palette_colors WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return model.ErrNotFound
	}
	return nil
}

// GetMonthSettings returns the saved per-month styling row for the given
// year+month, or nil (with no error) when the admin has not customized the
// month yet - callers fall back to the static MONTH_THEMES on the frontend.
func (r *CalendarRepository) GetMonthSettings(ctx context.Context, year, month int) (*model.CalendarMonthSettings, error) {
	var s model.CalendarMonthSettings
	err := r.pool.QueryRow(ctx,
		`SELECT id, year, month, accent_color, admin_id, created_at, updated_at
		 FROM calendar_month_settings WHERE year = $1 AND month = $2`,
		year, month,
	).Scan(&s.ID, &s.Year, &s.Month, &s.AccentColor, &s.AdminID, &s.CreatedAt, &s.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &s, nil
}

// UpsertMonthSettings inserts or replaces the styling row for a given year+month.
func (r *CalendarRepository) UpsertMonthSettings(ctx context.Context, year, month int, accentColor string, adminID *string) (*model.CalendarMonthSettings, error) {
	var s model.CalendarMonthSettings
	err := r.pool.QueryRow(ctx,
		`INSERT INTO calendar_month_settings (year, month, accent_color, admin_id)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT (year, month) DO UPDATE
		   SET accent_color = EXCLUDED.accent_color,
		       admin_id     = EXCLUDED.admin_id,
		       updated_at   = now()
		 RETURNING id, year, month, accent_color, admin_id, created_at, updated_at`,
		year, month, accentColor, adminID,
	).Scan(&s.ID, &s.Year, &s.Month, &s.AccentColor, &s.AdminID, &s.CreatedAt, &s.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &s, nil
}

// UpsertMonthNote inserts or updates the freeform note for a year+month.
func (r *CalendarRepository) UpsertMonthNote(ctx context.Context, year, month int, content string, adminID *string, sourceLocale string) (*model.CalendarMonthNote, error) {
	var n model.CalendarMonthNote
	err := r.pool.QueryRow(ctx,
		`INSERT INTO calendar_month_notes (year, month, content, admin_id, source_locale)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (year, month) DO UPDATE
		   SET content = EXCLUDED.content,
		       admin_id = EXCLUDED.admin_id,
		       source_locale = EXCLUDED.source_locale,
		       updated_at = now()
		 RETURNING id, year, month, content, admin_id, created_at, updated_at, source_locale`,
		year, month, content, adminID, sourceLocale,
	).Scan(&n.ID, &n.Year, &n.Month, &n.Content, &n.AdminID, &n.CreatedAt, &n.UpdatedAt, &n.SourceLocale)
	if err != nil {
		return nil, err
	}
	return &n, nil
}
