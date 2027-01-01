// Written by scripts/dev/panel-types.ts from packages/paper/src/component.rs. Don't edit it here.

/** What each prop is when a panel leaves it out. */
export const DEFAULTS: Record<string, Record<string, unknown>> = {
    "PaperFlex": {
        "key": "",
        "direction": "column",
        "align": "stretch",
        "justify": "start",
        "background": null,
        "gap": "none",
        "padding": "none",
        "paddingX": null,
        "paddingY": null,
        "width": null,
        "height": null,
        "wrap": false,
        "grow": false,
        "upTo": null,
        "share": null,
        "minWidth": null,
        "minHeight": null,
        "scrollable": false,
        "atEnd": null,
        "panes": false,
        "inert": false,
        "children": []
    },
    "PaperPage": {
        "key": "",
        "width": "normal",
        "fill": "never",
        "children": []
    },
    "PaperPanel": {
        "key": "",
        "menu": [],
        "children": []
    },
    "PaperSplit": {
        "key": "",
        "side": [],
        "detailActive": false,
        "detailTitle": "",
        "onDetailClose": null,
        "children": []
    },
    "PaperPlaces": {
        "key": "",
        "places": [],
        "children": []
    },
    "Place": {
        "title": "",
        "onBack": null
    },
    "PaperAside": {
        "key": "",
        "children": [],
        "aside": []
    },
    "PaperTabs": {
        "key": "",
        "vertical": false,
        "onTurn": null,
        "tabs": [],
        "tools": [],
        "children": []
    },
    "PaperPageHeader": {
        "icon": "",
        "title": "",
        "subtitle": "",
        "status": null,
        "children": []
    },
    "PaperGrid": {
        "key": "",
        "min": null,
        "columns": null,
        "phone": null,
        "fit": false,
        "even": false,
        "across": false,
        "gap": null,
        "children": []
    },
    "PaperSectionHeader": {
        "icon": "",
        "title": "",
        "front": [],
        "count": null,
        "quiet": false,
        "children": []
    },
    "PaperCard": {
        "key": "",
        "surface": "front",
        "padding": null,
        "gap": "none",
        "accent": null,
        "flex": false,
        "shrink": false,
        "minHeight": null,
        "onClick": null,
        "children": []
    },
    "PaperMediaCard": {
        "key": "",
        "banner": "",
        "bannerDark": "",
        "bannerTop": false,
        "banners": [],
        "tiles": [],
        "round": false,
        "bannerAlt": "",
        "instead": [],
        "icon": [],
        "picture": "",
        "symbol": "",
        "plainIcon": false,
        "overline": "",
        "overlineIcon": "",
        "title": "",
        "subtitle": "",
        "truncate": false,
        "description": "",
        "badge": [],
        "footerLeft": [],
        "footerRight": [],
        "disabled": false,
        "selected": null,
        "effect": null,
        "onClick": null,
        "onContextMenu": null
    },
    "PaperAvatar": {
        "key": "",
        "src": "",
        "tile": "",
        "alt": "",
        "size": "medium",
        "shape": "circle",
        "fallbackIcon": "",
        "accent": null,
        "picks": null,
        "editLabel": "",
        "onEdit": null,
        "onContextMenu": null
    },
    "PaperStatTile": {
        "icon": "",
        "label": "",
        "value": "",
        "tone": null,
        "meter": null
    },
    "PaperProgress": {
        "value": null,
        "variant": null
    },
    "PaperSeparator": {
        "direction": "horizontal",
        "flush": false
    },
    "PaperText": {
        "preset": "text",
        "size": null,
        "weight": null,
        "family": "body",
        "color": null,
        "truncate": false,
        "breakWord": false,
        "wide": false,
        "inset": false,
        "align": "stretch",
        "children": "",
        "colors": []
    },
    "StyledColor": {
        "name": "",
        "color": "",
        "light": "",
        "dark": ""
    },
    "PaperCode": {
        "wrap": false,
        "children": ""
    },
    "PaperIcon": {
        "symbol": "",
        "src": "",
        "color": null,
        "size": null,
        "textSize": null,
        "label": ""
    },
    "PaperBadge": {
        "variant": "monochrome",
        "icon": "",
        "children": ""
    },
    "PaperLoader": {
        "loaderStatus": "indeterminate",
        "size": "medium",
        "percent": null,
        "label": "",
        "subtitle": "",
        "centered": false
    },
    "PaperMarkdown": {
        "text": "",
        "pictures": {}
    },
    "PaperImage": {
        "src": "",
        "dark": "",
        "scale": null,
        "alt": "",
        "plain": false,
        "round": false,
        "square": false,
        "children": []
    },
    "PaperGallery": {
        "key": "",
        "label": "",
        "previous": "",
        "next": "",
        "pictures": [],
        "onOpen": null
    },
    "Shot": {
        "src": "",
        "dark": "",
        "alt": ""
    },
    "PaperFileBrowser": {
        "key": "",
        "rootLabel": "",
        "list": "",
        "source": "",
        "onSave": null,
        "saved": "",
        "onPut": null,
        "tools": [],
        "fileMenu": [],
        "folderMenu": [],
        "spaceMenu": []
    },
    "PaperSwatch": {
        "color": "primary",
        "own": "",
        "size": "medium"
    },
    "PaperTable": {
        "rows": [],
        "children": []
    },
    "PaperTableRow": {
        "label": "",
        "children": []
    },
    "PaperLoaderGroup": {
        "children": []
    },
    "PaperWizardStep": {
        "key": "",
        "width": "panel",
        "height": null,
        "fill": false,
        "step": 0,
        "steps": 0,
        "onEscape": null,
        "children": [],
        "back": [],
        "footer": []
    },
    "PaperQuote": {
        "variant": null,
        "icon": "",
        "title": "",
        "onDismiss": null,
        "children": []
    },
    "PaperError": {
        "title": "",
        "error": "",
        "fill": false,
        "action": "",
        "busy": false,
        "onAction": null
    },
    "PaperEmptyState": {
        "icon": "",
        "title": "",
        "description": "",
        "children": []
    },
    "PaperButton": {
        "key": "",
        "size": "medium",
        "variant": "primary",
        "icon": false,
        "fullWidth": false,
        "disabled": false,
        "busy": false,
        "done": false,
        "effect": false,
        "pressed": null,
        "wideWords": false,
        "wide": false,
        "autoFocus": false,
        "title": "",
        "keybind": "",
        "picks": null,
        "of": "",
        "href": "",
        "onClick": null,
        "children": []
    },
    "PaperButtonGroup": {
        "label": "",
        "size": "medium",
        "children": []
    },
    "PaperCopyButton": {
        "text": "",
        "title": "",
        "label": "",
        "variant": "primary",
        "disabled": false
    },
    "PaperLink": {
        "href": "",
        "size": null,
        "children": ""
    },
    "PaperToggle": {
        "key": "",
        "checked": false,
        "disabled": false,
        "title": "",
        "onChange": null
    },
    "PaperCollapsible": {
        "key": "",
        "icon": "",
        "title": "",
        "children": []
    },
    "PaperCheckbox": {
        "key": "",
        "checked": false,
        "disabled": false,
        "label": "",
        "description": "",
        "onChange": null
    },
    "PaperInput": {
        "key": "",
        "value": "",
        "label": "",
        "placeholder": "",
        "icon": "",
        "size": "medium",
        "type": "text",
        "fullWidth": false,
        "rows": null,
        "autoFocus": false,
        "disabled": false,
        "error": "",
        "invalid": false,
        "onInput": null,
        "onSubmit": null,
        "clears": false,
        "onEscape": null,
        "onChange": null,
        "onBlur": null,
        "maxLength": null,
        "choose": "",
        "action": []
    },
    "PaperStyledInput": {
        "key": "",
        "value": "",
        "label": "",
        "lines": null,
        "maxLength": null,
        "colors": [],
        "defaultColor": "",
        "formats": [],
        "autoFocus": false,
        "onInput": null
    },
    "PaperSettingList": {
        "key": "",
        "children": []
    },
    "PaperSettingItem": {
        "key": "",
        "title": "",
        "family": "body",
        "description": "",
        "warning": "",
        "only": null,
        "children": []
    },
    "PaperRange": {
        "key": "",
        "value": 0,
        "min": 0,
        "max": 0,
        "step": null,
        "formatValue": "",
        "marks": [],
        "disabled": false,
        "onChange": null
    },
    "PaperChip": {
        "icon": "",
        "shape": null,
        "selected": false,
        "count": null,
        "onClick": null,
        "children": ""
    },
    "PaperSelector": {
        "key": "",
        "direction": "vertical",
        "value": "",
        "onValueChange": null,
        "children": []
    },
    "PaperSelectorItem": {
        "value": "",
        "icon": [],
        "description": "",
        "disabled": false,
        "children": ""
    },
    "PaperSelectMenu": {
        "key": "",
        "value": "",
        "label": "",
        "placeholder": "",
        "disabled": false,
        "fullWidth": false,
        "searchable": false,
        "searchPlaceholder": "",
        "onValueChange": null,
        "children": []
    },
    "PaperSelectMenuItem": {
        "value": "",
        "icon": "",
        "front": [],
        "description": "",
        "disabled": false,
        "children": ""
    },
    "PaperList": {
        "key": "",
        "direction": "vertical",
        "variant": "separated",
        "value": "",
        "compact": false,
        "borderless": false,
        "standalone": false,
        "fullWidth": false,
        "clear": false,
        "scrollable": false,
        "flex": false,
        "onValueChange": null,
        "onReorder": null,
        "children": []
    },
    "PaperListItem": {
        "value": "",
        "icon": "",
        "front": [],
        "loaderStatus": null,
        "title": "",
        "description": "",
        "more": "",
        "about": [],
        "truncate": false,
        "status": null,
        "disabled": false,
        "onClick": null,
        "onClosed": null,
        "onContextMenu": null,
        "onPut": null,
        "moves": [],
        "fixed": false,
        "children": "",
        "actions": []
    },
    "PaperListAction": {
        "key": "",
        "icon": "",
        "disabled": false,
        "onClick": null,
        "children": ""
    },
    "PaperListLabel": {
        "children": ""
    },
    "PaperFileBar": {
        "key": "",
        "items": [],
        "named": false,
        "onNavigate": null,
        "onPut": null,
        "list": "",
        "mode": "icons",
        "onMode": null,
        "photos": false,
        "row": "tools",
        "children": []
    },
    "Crumb": {
        "value": "",
        "label": ""
    },
    "PaperPageBar": {
        "title": "",
        "crumbs": [],
        "onNavigate": null,
        "children": []
    },
    "PaperFileView": {
        "key": "",
        "label": "",
        "lists": [],
        "sources": [],
        "facts": [],
        "squares": [],
        "folder": "",
        "top": "",
        "mode": "icons",
        "headings": "month",
        "choosing": false,
        "sort": {},
        "flat": false,
        "dateLabel": "",
        "faded": [],
        "chosen": [],
        "chosenTag": "",
        "year": null,
        "renaming": false,
        "onSort": null,
        "onChoose": null,
        "onCount": null,
        "onKnown": null,
        "onOpen": null,
        "onRename": null,
        "onSave": null,
        "onDelete": null,
        "onCopy": null,
        "onCut": null,
        "onPaste": null,
        "onUndo": null,
        "onUp": null,
        "onPut": null,
        "fileMenu": [],
        "folderMenu": [],
        "severalMenu": [],
        "fileTools": [],
        "spaceMenu": [],
        "empty": []
    },
    "FileSort": {
        "by": "name",
        "down": false
    },
    "FileRef": {
        "list": "",
        "path": "",
        "kind": "file"
    },
    "PaperModal": {
        "key": "",
        "title": "",
        "icon": "",
        "size": "medium",
        "fill": false,
        "page": "",
        "crumbs": [],
        "onNavigate": null,
        "onBack": null,
        "onClose": null,
        "children": [],
        "footer": []
    },
    "PaperContextMenu": {
        "key": "",
        "target": "",
        "placement": "below",
        "onClose": null,
        "children": []
    },
    "PaperContextMenuItem": {
        "icon": "",
        "description": "",
        "keybind": "",
        "danger": false,
        "disabled": false,
        "wide": false,
        "checked": false,
        "hidden": false,
        "chooses": false,
        "picks": null,
        "tag": "",
        "untagged": false,
        "onClick": null,
        "children": ""
    },
    "PaperContextMenuSub": {
        "icon": "",
        "label": "",
        "children": []
    },
    "PaperContextMenuHeader": {
        "children": ""
    },
    "PaperTerminal": {
        "key": "",
        "stream": 0,
        "focused": false,
        "confirmPaste": false,
        "onFocus": null,
        "menu": []
    },
    "PaperMap": {
        "key": "",
        "file": "",
        "side": 0,
        "tiles": [],
        "whole": [
            0,
            0,
            0,
            0
        ],
        "goes": null,
        "markers": [],
        "axes": [
            "",
            ""
        ],
        "tools": [],
        "notes": [],
        "empty": []
    },
    "MapPlace": {
        "number": 0,
        "x": 0,
        "y": 0
    },
    "MapMarker": {
        "name": "",
        "x": 0,
        "y": 0,
        "src": ""
    },
    "PaperWidgetGrid": {
        "key": "",
        "phone": false,
        "editing": false,
        "children": [],
        "center": [],
        "note": [],
        "gallery": [],
        "onRoom": null,
        "onEdit": null,
        "onDone": null,
        "onMove": null,
        "onRemove": null,
        "onAdd": null
    },
    "PaperWidgetTile": {
        "key": "",
        "x": 0,
        "y": 0,
        "size": "1x1",
        "label": "",
        "children": []
    },
    "PaperWidgetGallery": {
        "title": "",
        "hint": "",
        "onBack": null,
        "children": []
    },
    "PaperWidgetPreview": {
        "key": "",
        "size": "1x1",
        "most": "1x1",
        "label": "",
        "disabled": false,
        "children": []
    },
    "PaperWidget": {
        "title": "",
        "icon": "",
        "picture": "",
        "detail": [],
        "action": [],
        "footer": [],
        "onPress": null,
        "pressLabel": "",
        "children": []
    },
    "PaperWidgetDot": {
        "tone": null,
        "children": ""
    },
    "PaperWidgetStat": {
        "value": "",
        "caption": "",
        "dot": null,
        "dotLabel": "",
        "tone": null,
        "meter": null,
        "meterTone": "primary",
        "label": "",
        "hint": ""
    },
    "PaperWidgetStats": {
        "label": "",
        "stats": []
    },
    "PaperWidgetRows": {
        "rows": []
    },
    "WidgetRow": {
        "key": "",
        "label": "",
        "code": false,
        "detail": "",
        "picture": "",
        "icon": "",
        "tone": null,
        "hollow": false,
        "about": "",
        "onClick": null
    },
    "PaperWidgetMessage": {
        "title": "",
        "description": "",
        "tone": null,
        "hint": "",
        "children": []
    },
    "PaperWidgetRing": {
        "label": "",
        "value": "",
        "fits": [],
        "trend": []
    },
    "WidgetPart": {
        "label": "",
        "share": 0,
        "detail": "",
        "color": null
    },
    "PaperWidgetTrend": {
        "label": "",
        "lines": [],
        "span": 0,
        "fill": false
    },
    "WidgetLine": {
        "label": "",
        "values": [],
        "color": "primary",
        "detail": ""
    },
    "PaperWidgetDrop": {
        "icon": "",
        "label": "",
        "onOffer": null,
        "children": ""
    },
    "PaperClock": {
        "size": "1x1"
    },
    "PaperStripes": {
        "label": "",
        "stripes": []
    },
    "PaperConsole": {
        "key": "",
        "file": "",
        "plain": false,
        "showInput": false,
        "placeholder": "",
        "prompt": "",
        "onCommand": null,
        "empty": []
    }
};

/** The props that hold something with props of its own. */
export const INSIDE: Record<string, Record<string, string>> = {
    "PaperPlaces": {
        "places": "Place"
    },
    "PaperStatTile": {
        "meter": "PaperProgress"
    },
    "PaperText": {
        "colors": "StyledColor"
    },
    "PaperGallery": {
        "pictures": "Shot"
    },
    "PaperStyledInput": {
        "colors": "StyledColor"
    },
    "PaperFileBar": {
        "items": "Crumb"
    },
    "PaperFileView": {
        "sort": "FileSort",
        "faded": "FileRef"
    },
    "PaperMap": {
        "goes": "MapPlace",
        "markers": "MapMarker"
    },
    "PaperWidgetStats": {
        "stats": "PaperWidgetStat"
    },
    "PaperWidgetRows": {
        "rows": "WidgetRow"
    },
    "PaperWidgetRing": {
        "fits": "WidgetPart",
        "trend": "PaperWidgetTrend"
    },
    "PaperWidgetTrend": {
        "lines": "WidgetLine"
    }
};
