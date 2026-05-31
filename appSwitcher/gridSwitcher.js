// -*- mode: js; js-indent-level: 4; indent-tabs-mode: nil -*-
//
// GridSwitcher: an alt+tab mode whose visual layout matches the
// window-selector (Scale) view.
//
// Background uses the EXACT pattern from overview.js _animateVisible
// (the window selector itself):
//
//     desktopBackground = Meta.X11BackgroundActor (full brightness wallpaper)
//     backgroundShade   = St.Bin with style_class
//                         'workspace-overview-background-shade'
//                         (CSS: background-color: rgba(0, 0, 0, 0.2);)
//     both nested in a Clutter.Actor parent in global.overlay_group
//
// The wallpaper actor is opaque, so the real windows under window_group
// are covered automatically — no need to hide window_group.  The 20%
// black shade is what creates the dimmed look.
//
// Grid layout uses the same slot algorithm as workspace.js
// (_computeAllWindowSlots / _getSlotGeometry / _computeWindowLayout).
//
// Selection uses the 'window-border' CSS class, sized to the clone (NOT
// the cell), border width read live from the theme via style-changed —
// this mirrors workspace.js WindowOverlay.updatePositions exactly.

const Lang = imports.lang;

const Clutter   = imports.gi.Clutter;
const St        = imports.gi.St;
const Meta      = imports.gi.Meta;
const Pango     = imports.gi.Pango;
const Cinnamon  = imports.gi.Cinnamon;
const Mainloop  = imports.mainloop;

const AppSwitcher = imports.ui.appSwitcher.appSwitcher;
const Main        = imports.ui.main;
const Tweener     = imports.ui.tweener;
const WindowUtils = imports.misc.windowUtils;

const FADE_TIME       = 0.15;  // seconds
const SLOT_FRACTION   = 0.99;  // matches workspace.js DEFAULT_SLOT_FRACTION
const CAPTION_SPACING = 6;     // px gap below clone before caption (CSS: -cinnamon-caption-spacing)
const CAPTION_HEIGHT  = 34;    // estimated height of window-caption widget
const BORDER_WIDTH    = 3;     // fallback only — real width is read from the theme

function GridSwitcher() {
    this._init.apply(this, arguments);
}

GridSwitcher.prototype = {
    __proto__: AppSwitcher.AppSwitcher.prototype,

    _init: function() {
        AppSwitcher.AppSwitcher.prototype._init.apply(this, arguments);

        // ── Background: From overview.js _animateVisible (lines 253–268)
        this._bgGroup = new Clutter.Actor();
        this._bgGroup.set_position(0, 0);
        global.overlay_group.add_actor(this._bgGroup);

        let desktopBackground;
        if (!Meta.is_wayland_compositor()) {
            desktopBackground = Meta.X11BackgroundActor.new_for_display(global.display);
        } else {
            desktopBackground = new Clutter.Actor();
        }
        this._bgGroup.add_actor(desktopBackground);

        let backgroundShade = new St.Bin({
            style_class: 'workspace-overview-background-shade',
        });
        backgroundShade.set_size(global.screen_width, global.screen_height);
        this._bgGroup.add_actor(backgroundShade);

        this._bgGroup.opacity = 0;

        // ── Foreground: clones, captions, selection border ───────────────
        this.actor = new St.Widget({
            name:     'gridSwitcherPopup',
            visible:  false,
            reactive: true,
        });
        this.actor.set_size(global.screen_width, global.screen_height);
        this.actor.set_position(0, 0);
        Main.uiGroup.add_actor(this.actor);

        // Selection border — 'window-border' CSS class, width read from theme
        this._borderWidth = BORDER_WIDTH;
        this._selectionBorder = new St.Widget({
            style_class: 'window-border',
            important:   true,
        });
        this._selectionBorder.hide();
        this._selectionBorder.connect('style-changed', Lang.bind(this, function() {
            let node = this._selectionBorder.get_theme_node();
            let bw = node.get_border_width(St.Side.TOP);
            if (bw > 0 && bw !== this._borderWidth) {
                this._borderWidth = bw;
                if (this._tiles && this._tiles.length > 0)
                    this._updateHighlight();
            }
        }));
        this.actor.add_actor(this._selectionBorder);

        this._tiles = [];

        if (!this._setupModal())
            return;

        this._buildGrid();

        this.actor.opacity = 0;
        this.actor.show();
    },

    // ── Abstract method implementations ──────────────────────────────────

    _show: function() {
        Main.panelManager.panels.forEach(function(panel) {
            panel.actor.set_reactive(false);
        });

        this._initialDelayTimeoutId = 0;

        // Fade the dimmed-wallpaper background and the foreground in together
        Tweener.addTween(this._bgGroup, {
            opacity:    255,
            time:       FADE_TIME,
            transition: 'easeOutQuad',
        });
        Tweener.addTween(this.actor, {
            opacity:    255,
            time:       FADE_TIME,
            transition: 'easeOutQuad',
        });

        this._next();
    },

    _hide: function() {
        Main.panelManager.panels.forEach(function(panel) {
            panel.actor.set_reactive(true);
        });

        Tweener.addTween(this._bgGroup, {
            opacity:    0,
            time:       FADE_TIME,
            transition: 'easeOutQuad',
        });
        Tweener.addTween(this.actor, {
            opacity:    0,
            time:       FADE_TIME,
            transition: 'easeOutQuad',
            onComplete: Lang.bind(this, this._destroyActors),
        });
    },

    _destroyActors: function() {
        if (this._bgGroup) {
            global.overlay_group.remove_actor(this._bgGroup);
            this._bgGroup.destroy();
            this._bgGroup = null;
        }
        if (this.actor) {
            Main.uiGroup.remove_actor(this.actor);
            this.actor.destroy();
        }
    },

    _onDestroy: function() {
        // Safety net for the failed-modal-grab path where _hide is never
        // reached.  Destroying the bg group again is harmless because
        // _destroyActors guards with `if (this._bgGroup)`.
        if (this._bgGroup) {
            global.overlay_group.remove_actor(this._bgGroup);
            this._bgGroup.destroy();
            this._bgGroup = null;
        }
    },

    _createList: function() {},

    _updateList: function(direction) {
        if (direction !== 0) return;
        this._buildGrid();
    },

    _selectNext: function() {
        this._currentIndex = (this._currentIndex + 1) % this._windows.length;
    },

    _selectPrevious: function() {
        this._currentIndex = (this._currentIndex - 1 + this._windows.length) % this._windows.length;
    },

    _onWorkspaceSelected: function() {
        this._windows = AppSwitcher.getWindowsForBinding(this._binding);
        this._currentIndex = 0;
        this._buildGrid();
    },

    _setCurrentWindow: function(window) {
        this._updateHighlight();
    },

    // ── Slot algorithm (copied from workspace.js) ─────────────────────────

    _computeAllWindowSlots: function(n) {
        if (n <= 0) return [];

        let gridWidth  = Math.ceil(Math.sqrt(n));
        let gridHeight = Math.ceil(n / gridWidth);
        let xFraction  = SLOT_FRACTION / gridWidth;
        let yFraction  = SLOT_FRACTION / gridHeight;

        let slots = [];
        for (let i = 0; i < n; i++) {
            let col = i % gridWidth;
            let row = Math.floor(i / gridWidth);
            slots.push([
                (0.5 + col) / gridWidth,
                (0.5 + row) / gridHeight,
                xFraction,
                yFraction,
            ]);
        }

        let lastRowCount = n % gridWidth;
        if (lastRowCount !== 0) {
            let extraSpace = 1 - lastRowCount / gridWidth;
            for (let i = n - lastRowCount; i < n; i++) {
                slots[i][0] += extraSpace / 2;
            }
        }

        return slots;
    },

    _getSlotGeometry: function(slot, availX, availY, availW, availH) {
        let cellW = availW * slot[2];
        let cellH = availH * slot[3];
        let x = availX + slot[0] * availW - cellW / 2;
        let y = availY + slot[1] * availH - cellH / 2;
        return [x, y, cellW, cellH];
    },

    // ── Grid construction ─────────────────────────────────────────────────

    _buildGrid: function() {
        for (let i = 0; i < this._tiles.length; i++) {
            let t = this._tiles[i];
            this.actor.remove_actor(t.cloneContainer);
            t.cloneContainer.destroy();
            this.actor.remove_actor(t.caption);
            t.caption.destroy();
        }
        this._tiles = [];

        let windows = this._windows;
        if (!windows || windows.length === 0) return;

        let monitor = this._activeMonitor;
        let margin  = Math.round(monitor.width * 0.01);
        let availX  = monitor.x + margin;
        let availY  = monitor.y + margin;
        let availW  = monitor.width  - margin * 2;
        let availH  = monitor.height - margin * 2;

        let slots   = this._computeAllWindowSlots(windows.length);
        let tracker = Cinnamon.WindowTracker.get_default();
        let bw      = this._borderWidth;

        for (let i = 0; i < windows.length; i++) {
            let win  = windows[i];
            let slot = slots[i];

            let geom  = this._getSlotGeometry(slot, availX, availY, availW, availH);
            let slotX = geom[0];
            let slotY = geom[1];
            let slotW = geom[2];
            let slotH = geom[3];

            let chromeTop    = bw;
            let chromeBottom = CAPTION_HEIGHT + CAPTION_SPACING;
            let chromeSide   = bw;

            let cellAvailW = slotW - chromeSide * 2;
            let cellAvailH = slotH - chromeTop - chromeBottom;

            // Scale based on the FRAME rect (not the buffer rect, which
            // would include the window's drop shadow).  Then size the
            // container to the frame rect and apply Clutter scaling — the
            // exact technique used by workspace.js WindowClone.refreshClone
            // / WindowOverlay.updatePositions, so the highlight border
            // surrounds the visible window edges and not the shadow.
            let frame = win.get_frame_rect();
            let scale = Math.min(cellAvailW / Math.max(frame.width, 1),
                                 cellAvailH / Math.max(frame.height, 1), 1.0);
            let scaledW = Math.round(frame.width  * scale);
            let scaledH = Math.round(frame.height * scale);

            let cloneX = Math.round(slotX + (slotW - scaledW) / 2);
            let cloneY = Math.round(slotY + (slotH - scaledH - chromeBottom + chromeTop) / 2);

            // Native-size clones — scaling is applied via set_scale() below.
            let clones = WindowUtils.createWindowClone(win, 0, 0, true);

            let cloneContainer = new Clutter.Actor({ reactive: true });
            cloneContainer.set_size(frame.width, frame.height);
            cloneContainer.set_position(cloneX, cloneY);
            cloneContainer.set_scale(scale, scale);
            for (let j = 0; j < clones.length; j++) {
                let c = clones[j];
                let leftGap = frame.x - c.x;
                let topGap  = frame.y - c.y;
                if (j !== 0) {
                    // Clip transients (dialogs etc) to the primary frame
                    c.actor.set_clip(leftGap, topGap, frame.width, frame.height);
                }
                c.actor.set_position(-leftGap, -topGap);
                cloneContainer.add_actor(c.actor);
            }

            // Caption: app icon + title, using window-caption CSS class
            let app     = tracker.get_window_app(win);
            let caption = new St.BoxLayout({
                style_class: 'window-caption',
                reactive:    true,
                important:   true,
            });
            caption._spacing = CAPTION_SPACING;

            if (app) {
                let icon = app.create_icon_texture_for_window(16, win);
                caption.add_actor(icon);
            }
            let titleLabel = new St.Label({ text: win.get_title() || '' });
            titleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            caption.add_actor(titleLabel);

            let captionWidth = Math.min(scaledW, Math.round(slotW));
            caption.set_width(captionWidth);
            let captionX = Math.round(cloneX + (scaledW - captionWidth) / 2);
            let captionY = Math.round(cloneY + scaledH + CAPTION_SPACING);
            caption.set_position(captionX, captionY);

            let idx = i;
            let onPress = Lang.bind(this, function() {
                this._currentIndex = idx;
                this._activateSelected();
            });
            let onEnter = Lang.bind(this, function() {
                if (this._mouseActive) {
                    this._currentIndex = idx;
                    this._updateHighlight();
                }
            });
            cloneContainer.connect('button-press-event', onPress);
            cloneContainer.connect('enter-event',        onEnter);
            caption.connect       ('button-press-event', onPress);
            caption.connect       ('enter-event',        onEnter);

            this.actor.add_actor(cloneContainer);
            this.actor.add_actor(caption);

            this._tiles.push({
                cloneContainer: cloneContainer,
                caption:        caption,
                cloneX:         cloneX,
                cloneY:         cloneY,
                cloneW:         scaledW,
                cloneH:         scaledH,
            });
        }

        this._selectionBorder.raise_top();
        this._updateHighlight();
    },

    // ── Selection highlight ───────────────────────────────────────────────

    _updateHighlight: function() {
        if (this._tiles.length === 0) return;

        let tile = this._tiles[this._currentIndex];
        if (!tile) return;

        let bw = this._borderWidth;
        this._selectionBorder.set_position(tile.cloneX - bw, tile.cloneY - bw);
        this._selectionBorder.set_size(tile.cloneW + 2 * bw, tile.cloneH + 2 * bw);
        this._selectionBorder.show();
        this._selectionBorder.raise_top();

        for (let i = 0; i < this._tiles.length; i++) {
            if (i === this._currentIndex) {
                this._tiles[i].caption.add_style_pseudo_class('focus');
            } else {
                this._tiles[i].caption.remove_style_pseudo_class('focus');
            }
        }
    },
};
