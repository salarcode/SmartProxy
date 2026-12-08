/*
 * This file is part of SmartProxy <https://github.com/salarcode/SmartProxy>,
 * Copyright (C) 2022 Salar Khalilzadeh <salar2k@gmail.com>
 *
 * SmartProxy is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * SmartProxy is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with SmartProxy.  If not, see <http://www.gnu.org/licenses/>.
 */
import { Debug } from '../lib/Debug';
import { Utils } from '../lib/Utils';
import { api } from '../lib/environment';
import { monitorUrlsSchemaFilter } from './definitions';
import { TabDataType, TabManager } from './TabManager';

/** The little we keep per request, instead of the browser's full request details */
export interface MonitoredRequest {
	requestId: string;
	tabId: number;
	url: string;
	startTime: number;
	/** Headers are received, the connection works */
	isHealthy: boolean;
	isTimedOut: boolean;
	/** Background requests (tabId < 0) for the same url as tab requests, and the other way around */
	related: MonitoredRequest[] | null;
}

export type RequestMonitorCallback = (event: RequestMonitorEvent, request: MonitoredRequest) => void;

const ignoredErrorUrlPrefixes = ['file:', 'chrome:', 'edge:', 'about:', 'data:', 'moz-'];

export class WebRequestMonitor {
	private static readonly timerInterval = 1500;
	private static readonly requestTimeoutTime = 5000;
	/** Hard cap: requests older than this are evicted even if no completion event ever arrives */
	private static readonly requestMaxLifetime = 60000;

	private static isMonitoring = false;
	private static monitorCallback: RequestMonitorCallback = null;
	private static isEnabled: () => boolean = () => true;
	private static timer: any = null;
	private static requests = new Map<string, MonitoredRequest>();
	private static debugInfo = false;

	/**
	 * @param isEnabled checked for every new request, nothing is tracked while it returns false
	 */
	public static startMonitor(callback: RequestMonitorCallback, isEnabled?: () => boolean) {
		if (WebRequestMonitor.isMonitoring) return;

		const filter = { urls: monitorUrlsSchemaFilter };
		const events = WebRequestMonitor.events;
		api.webRequest.onBeforeRequest.addListener(events.onBeforeRequest, filter);
		api.webRequest.onHeadersReceived.addListener(events.onHeadersReceived, filter);
		api.webRequest.onBeforeRedirect.addListener(events.onBeforeRedirect, filter);
		api.webRequest.onErrorOccurred.addListener(events.onErrorOccurred, filter);
		api.webRequest.onCompleted.addListener(events.onCompleted, filter);

		// unsubscribing when tab got removed
		TabManager.TabRemoved.on(events.onTabRemovedInternal);

		WebRequestMonitor.monitorCallback = callback;
		if (isEnabled)
			WebRequestMonitor.isEnabled = isEnabled;
		WebRequestMonitor.isMonitoring = true;
	}

	private static timerTick() {
		const requests = WebRequestMonitor.requests;

		if (requests.size === 0) {
			// nothing left to monitor; stop the timer until a new request arrives
			clearInterval(WebRequestMonitor.timer);
			WebRequestMonitor.timer = null;
			return;
		}

		const now = Date.now();

		// deleting entries while iterating a Map is safe, deleted ones are skipped
		for (const req of requests.values()) {
			const elapsed = now - req.startTime;

			if (elapsed >= WebRequestMonitor.requestMaxLifetime) {
				// Completion events may never arrive (e.g. redirects outside the
				// monitored url filter or events lost while the MV3 service worker
				// was suspended). Evict so the requests table cannot grow forever.
				// Healthy requests (e.g. downloads or streams) are dropped silently,
				// otherwise their host would stay marked as failed since no completion would clear it.
				if (!req.isHealthy) {
					req.isTimedOut = true;
					WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestTimeout, req);
				}
				WebRequestMonitor.removeRequest(req);
				continue;
			}

			if (elapsed < WebRequestMonitor.requestTimeoutTime || req.isHealthy)
				continue;

			// NOTE: timeout is sent on every tick on purpose, because the failed 'host'
			// loses its error mark if another successful request from the same 'host' happens
			req.isTimedOut = true;
			WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestTimeout, req);
		}
	}

	private static raiseEvent(event: RequestMonitorEvent, req: MonitoredRequest, additional?: string) {
		// background requests are only helpers for the tab requests, no events for them
		if (req.tabId < 0)
			return;

		WebRequestMonitor.monitorCallback?.(event, req);

		if (WebRequestMonitor.debugInfo)
			Debug.log(`${req.tabId}-${req.requestId}>`, RequestMonitorEvent[event], req.url, additional || '');
	}

	private static addRequest(details: any) {
		const requests = WebRequestMonitor.requests;
		const req: MonitoredRequest = {
			requestId: details.requestId,
			tabId: details.tabId,
			url: details.url,
			startTime: Date.now(),
			isHealthy: false,
			isTimedOut: false,
			related: null,
		};

		if (req.tabId < 0) {
			// background requests are only monitored when a tab request has the same url
			const related: MonitoredRequest[] = [];
			for (const other of requests.values()) {
				if (other.tabId >= 0 && other.url === req.url)
					related.push(other);
			}
			if (!related.length)
				return null;

			req.related = related;
			for (const other of related) {
				if (other.related)
					other.related.push(req);
				else
					other.related = [req];
			}
		}

		requests.set(req.requestId, req);

		if (!WebRequestMonitor.timer)
			WebRequestMonitor.timer = setInterval(WebRequestMonitor.timerTick, WebRequestMonitor.timerInterval);

		return req;
	}

	/**
	 * Removes the request and detaches it from its related requests.
	 * Background requests left without any tab request are removed too.
	 */
	private static removeRequest(req: MonitoredRequest) {
		const requests = WebRequestMonitor.requests;
		if (requests.get(req.requestId) === req)
			requests.delete(req.requestId);

		const related = req.related;
		if (!related)
			return;
		req.related = null;

		for (const other of related) {
			const list = other.related;
			if (!list)
				continue;

			const index = list.indexOf(req);
			if (index > -1)
				list.splice(index, 1);

			if (!list.length) {
				other.related = null;
				if (other.tabId < 0 && requests.get(other.requestId) === other)
					requests.delete(other.requestId);
			}
		}
	}

	private static isIgnoredError(error: string, url: string): boolean {
		if (error === 'net::ERR_INCOMPLETE_CHUNKED_ENCODING' ||
			error.includes('BLOCKED') ||
			error.startsWith('net::ERR_FILE_') ||
			error.startsWith('NS_ERROR_ABORT'))
			return true;

		const checkUrl = url.toLowerCase();
		return ignoredErrorUrlPrefixes.some(prefix => checkUrl.startsWith(prefix)) ||
			checkUrl.includes('://127.0.0.1');
	}

	private static events = {
		onBeforeRequest(details: any) {
			// redirects reuse the requestId and start again, drop the old entry first
			const existing = WebRequestMonitor.requests.get(details.requestId);
			if (existing)
				WebRequestMonitor.removeRequest(existing);

			if (!WebRequestMonitor.isEnabled())
				return;

			// WebSocket connections are long-lived, don't track them.
			// URL check is a fallback for browsers that don't report the 'websocket' type
			const url: string = details.url;
			if (details.type === 'websocket' ||
				(url && (url.startsWith('ws://') || url.startsWith('wss://'))))
				return;

			const req = WebRequestMonitor.addRequest(details);
			if (req)
				WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestStart, req);
		},
		onHeadersReceived(details: any) {
			const req = WebRequestMonitor.requests.get(details.requestId);
			if (!req) return;

			req.isHealthy = true;

			if (req.isTimedOut) {
				req.isTimedOut = false;
				WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestRevertTimeout, req);
			}
		},
		onBeforeRedirect(details: any) {
			const redirectUrl: string = details.redirectUrl;
			if (!redirectUrl) return;

			const req = WebRequestMonitor.requests.get(details.requestId);
			if (!req) return;

			WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestRedirected, req, 'to> ' + redirectUrl);

			// 'requestId' doesn't change for redirects, the request is still the same
			// and 'onBeforeRequest' will happen again for the new url.
			// Redirects to local pages or to the same url won't, so they are complete.
			if (Utils.isUrlLocal(redirectUrl) || req.url === redirectUrl)
				WebRequestMonitor.events.onCompleted(details);
		},
		onCompleted(details: any) {
			const req = WebRequestMonitor.requests.get(details.requestId);
			if (!req) return;

			// a completed background request means its tab requests got their response too.
			// This completes all tab requests with the same url, even in other tabs; intentional, it only clears failures
			if (req.tabId < 0 && req.related) {
				for (const tabRequest of [...req.related]) {
					WebRequestMonitor.removeRequest(tabRequest);
					WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestComplete, tabRequest);
				}
			}

			WebRequestMonitor.removeRequest(req);
			WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestComplete, req);
		},
		onErrorOccurred(details: any) {
			const req = WebRequestMonitor.requests.get(details.requestId);
			if (!req) return;

			// a failed background request doesn't mean its tab requests failed,
			// e.g. service workers can still respond from cache
			WebRequestMonitor.removeRequest(req);
			if (req.tabId < 0)
				return;

			const error: string = details.error || '';
			if (WebRequestMonitor.isIgnoredError(error, req.url))
				return;

			if (error === 'net::ERR_ABORTED') {
				// aborted after a timeout, e.g. the user gave up on it
				if (req.isTimedOut)
					WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestTimeoutAborted, req);
				return;
			}

			WebRequestMonitor.raiseEvent(RequestMonitorEvent.RequestError, req, error);
		},
		onTabRemovedInternal(tabData: TabDataType) {
			const tabId = tabData?.tabId;
			if (tabId == null)
				return;

			for (const req of WebRequestMonitor.requests.values()) {
				if (req.tabId === tabId)
					WebRequestMonitor.removeRequest(req);
			}
		}
	};
}

export enum RequestMonitorEvent {
	RequestStart,
	RequestTimeout,
	/** When was timed-out but eventually headers are received  */
	RequestRevertTimeout,
	RequestRedirected,
	RequestComplete,
	RequestTimeoutAborted,
	RequestError,
}
