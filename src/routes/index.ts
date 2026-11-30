import { createRouter, createWebHashHistory } from 'vue-router';
import { ipcBatch } from '@/tools/ipc.batch';

const routes = [
	{ path: '/desktop', component: () => import('@/views/DesktopView.vue') },
	{ path: '/panel', component: () => import('@/views/PanelView.vue') },
	// La ruta donde el plugin del menú contextual dibuja su ventana. El nombre
	// lo fija el plugin.
	{
		path: '/vsk-context-menu',
		component: () => import('@/views/ContextMenuView.vue'),
	},
	{
		path: '/connect',
		component: () => import('@/views/ConnectMenuView.vue'),
	},
	{
		path: '/control_center',
		component: () => import('@/views/ControlCenterView.vue'),
	},
	{
		path: '/assistant',
		component: () => import('@/views/AssistantChatView.vue'),
	},
	{
		path: '/clipboard',
		component: () => import('@/views/ClipboardView.vue'),
	},
	{
		path: '/applets',
		children: [
			{
				path: 'bluetooth',
				component: () => import('@/views/applets/BluetoothAppletView.vue'),
			},
			{
				path: 'network',
				component: () => import('@/views/applets/NetworkAppletView.vue'),
			},
			{
				path: 'audio',
				component: () => import('@/views/applets/AudioAppletView.vue'),
			},
			{
				path: 'tray-popup',
				component: () => import('@/views/applets/TrayPopupView.vue'),
			},
			{
				path: 'privacy',
				component: () => import('@/views/applets/PrivacyAppletView.vue'),
			},
			{
				path: 'phoenix',
				component: () => import('@/views/applets/PhoenixAppletView.vue'),
			},
			{
				path: 'music',
				component: () => import('@/views/applets/MusicAppletView.vue'),
			},
			{
				path: 'screen-time',
				component: () => import('@/views/applets/ScreenTimeAppletView.vue'),
			},
			// El tablero de fecha, colgado del reloj del panel.
			{
				path: 'date',
				component: () => import('@/views/applets/DateBoardAppletView.vue'),
			},
			// El menú de aplicaciones es un applet más: ver `windows_apps/menu.rs`.
			{ path: 'menu', component: () => import('@/views/MenuView.vue') },
		],
	},
	{
		path: '/apps',
		children: [
			{
				path: 'terminal',
				component: () => import('@/views/apps/TerminalView.vue'),
			},
			{ path: 'osd-popup', component: () => import('@/views/apps/OsdPopupView.vue') },
			{
				path: 'session-popup',
				component: () => import('@/views/apps/SessionPopupView.vue'),
			},
			// El selector rápido de fondos: ver `windows_apps/wallpaper_picker.rs`.
			{
				path: 'wallpaper-picker',
				component: () => import('@/views/apps/WallpaperPickerView.vue'),
			},
		],
	},
];

export const router = createRouter({
	history: createWebHashHistory(),
	routes,
});

/**
 * Prefetch data for the target view before navigation completes.
 * This fires a single batched IPC request with all commands the target view needs,
 * warming the cache so the component can render faster on mount.
 */
router.beforeEach((to, _from, next) => {
	void ipcBatch.prefetch(to.path);
	next();
});
