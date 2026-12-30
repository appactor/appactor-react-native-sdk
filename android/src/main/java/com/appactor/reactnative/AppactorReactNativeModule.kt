package com.appactor.reactnative

import com.appactor.plugin.AppActorPlugin
import com.appactor.plugin.events.PluginEventListener
import com.appactor.ui.plugin.AppActorUIPlugin
import com.appactor.ui.plugin.UiPluginEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference
import org.json.JSONException
import org.json.JSONObject

class AppactorReactNativeModule(
  reactContext: ReactApplicationContext,
) : NativeAppActorSpec(reactContext), LifecycleEventListener {
  @Volatile private var invalidated = false
  internal var postToUiThread: (Runnable) -> Unit = { UiThreadUtil.runOnUiThread(it) }

  init {
    reactApplicationContext.addLifecycleEventListener(this)
    AppActorPlugin.setContext(reactApplicationContext)
    registerInstance(this)
    syncCurrentActivity()
    AppActorPlugin.startEventListening()
  }

  override fun getName(): String = "AppactorReactNative"

  override fun execute(method: String, payload: String, promise: Promise) {
    syncCurrentActivity()
    val decision = prepareOwnershipCall(method, payload, this)
    if (decision.shortCircuit) {
      postToUiThread(Runnable {
        promise.resolve(SUCCESS_TRUE_ENVELOPE)
      })
      return
    }
    val callback: (String) -> Unit = { response ->
      finishOwnershipCall(decision, this, response)
      postToUiThread(Runnable {
        promise.resolve(response)
      })
    }
    if (method in uiMethods) {
      AppActorUIPlugin.execute(method, payload, callback)
    } else {
      AppActorPlugin.execute(method, payload, callback)
    }
  }

  override fun onHostResume() {
    syncCurrentActivity()
    // Re-assert both shared listener relays so events continue if another host
    // replaced or cleared the process-global listener slots.
    registerInstance(this)
    AppActorPlugin.startEventListening()
  }

  override fun onHostPause() {
    // Do not clear the activity on pause. Google Play Billing only needs a
    // valid (not necessarily resumed) Activity to launch the billing flow, and
    // the WeakReference already prevents leaks. Clearing here would reject a
    // purchase dispatched during a transient pause with MISSING_ACTIVITY.
  }

  override fun onHostDestroy() {
    AppActorPlugin.setActivity(null)
    AppActorUIPlugin.setActivity(null)
  }

  override fun invalidate() {
    invalidated = true
    reactApplicationContext.removeLifecycleEventListener(this)
    val unregister = unregisterInstance(this)
    if (unregister.shouldDisableIdentityTokenProvider) {
      AppActorPlugin.execute(
        "set_identity_token_provider_enabled",
        """{"enabled":false}""",
      ) {}
    }
    if (unregister.shouldStopListening) {
      AppActorPlugin.stopEventListening()
    }
    AppActorPlugin.setActivity(null)
    AppActorUIPlugin.setActivity(null)
    super.invalidate()
  }

  override fun addListener(eventName: String) {
    // NativeEventEmitter requires these hooks on the backing module even when
    // the actual event routing is handled through the shared device emitter.
  }

  override fun removeListeners(count: Double) {
    // Intentionally a no-op: AppActorPlugin manages its own native listeners.
  }

  private fun syncCurrentActivity() {
    val activity = reactApplicationContext.currentActivity
    AppActorPlugin.setActivity(activity)
    AppActorUIPlugin.setActivity(activity)
  }

  private fun emitEvent(eventName: String, jsonPayload: String) {
    UiThreadUtil.runOnUiThread {
      if (invalidated || !reactApplicationContext.hasActiveReactInstance()) {
        return@runOnUiThread
      }

      val payload = Arguments.createMap().apply {
        putString("name", eventName)
        putString("json", jsonPayload)
      }

      reactApplicationContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("appactor_event", payload)
    }
  }

  companion object {
    private const val SUCCESS_TRUE_ENVELOPE = """{"success":true}"""
    private const val EVENT_SCREEN_ACTION_REQUESTED = "screen_action_requested"
    private const val EVENT_SCREEN_PERMISSION_REQUESTED = "screen_permission_requested"
    private const val EVENT_SCREEN_URL_OPEN_REQUESTED = "screen_url_open_requested"
    private const val EVENT_IDENTITY_TOKEN_REQUESTED = "identity_token_requested"

    private enum class ClaimKind {
      NONE,
      ACTION,
      PERMISSION,
      URL_OPENER,
      IDENTITY_TOKEN_PROVIDER,
    }

    private data class UnregisterResult(
      val shouldStopListening: Boolean,
      val shouldDisableIdentityTokenProvider: Boolean,
    )

    private class OwnershipDecision(
      val shortCircuit: Boolean,
      val claimKind: ClaimKind,
      val actionName: String?,
    ) {
      companion object {
        val FORWARD = OwnershipDecision(false, ClaimKind.NONE, null)
        val SHORT_CIRCUIT = OwnershipDecision(true, ClaimKind.NONE, null)
      }
    }

    private val instancesLock = Any()
    private val liveInstances = mutableListOf<WeakReference<AppactorReactNativeModule>>()
    private val actionOwners = mutableMapOf<String, WeakReference<AppactorReactNativeModule>>()
    private var permissionOwner: WeakReference<AppactorReactNativeModule>? = null
    private var urlOpenerOwner: WeakReference<AppactorReactNativeModule>? = null
    private var identityTokenProviderOwner: WeakReference<AppactorReactNativeModule>? = null

    private val coreEventRelay = PluginEventListener { eventName, jsonPayload ->
      deliverCoreEvent(eventName, jsonPayload)
    }

    private val uiEventRelay = UiPluginEventListener { eventName, jsonPayload ->
      deliverUiEvent(eventName, jsonPayload)
    }

    private fun registerInstance(instance: AppactorReactNativeModule) {
      synchronized(instancesLock) {
        liveInstances.removeAll {
          val ref = it.get()
          ref == null || ref === instance
        }
        liveInstances.add(WeakReference(instance))
        AppActorPlugin.eventListener = coreEventRelay
        AppActorUIPlugin.eventListener = uiEventRelay
      }
    }

    private fun unregisterInstance(instance: AppactorReactNativeModule): UnregisterResult {
      synchronized(instancesLock) {
        liveInstances.removeAll {
          val ref = it.get()
          ref == null || ref === instance
        }
        actionOwners.entries.removeAll { (_, ref) ->
          val owner = ref.get()
          owner == null || owner === instance
        }
        val currentPermission = permissionOwner?.get()
        if (currentPermission == null || currentPermission === instance) {
          permissionOwner = null
        }
        val currentUrlOpener = urlOpenerOwner?.get()
        if (currentUrlOpener == null || currentUrlOpener === instance) {
          urlOpenerOwner = null
        }
        var shouldDisableIdentityTokenProvider = false
        val currentIdentityTokenProvider = identityTokenProviderOwner?.get()
        if (currentIdentityTokenProvider == null) {
          identityTokenProviderOwner = null
        } else if (currentIdentityTokenProvider === instance) {
          identityTokenProviderOwner = null
          shouldDisableIdentityTokenProvider = true
        }
        if (liveInstances.isNotEmpty()) {
          return UnregisterResult(
            shouldStopListening = false,
            shouldDisableIdentityTokenProvider = shouldDisableIdentityTokenProvider,
          )
        }
        var shouldStopListening = false
        if (AppActorPlugin.eventListener === coreEventRelay) {
          AppActorPlugin.eventListener = null
          shouldStopListening = true
        }
        if (AppActorUIPlugin.eventListener === uiEventRelay) {
          AppActorUIPlugin.eventListener = null
        }
        return UnregisterResult(
          shouldStopListening = shouldStopListening,
          shouldDisableIdentityTokenProvider = shouldDisableIdentityTokenProvider,
        )
      }
    }

    private fun deliverCoreEvent(eventName: String, jsonPayload: String) {
      if (eventName == EVENT_IDENTITY_TOKEN_REQUESTED) {
        val target = synchronized(instancesLock) {
          val owner = identityTokenProviderOwner?.get()
          if (owner == null) {
            identityTokenProviderOwner = null
          }
          owner
        }
        target?.emitEvent(eventName, jsonPayload)
        return
      }
      fanOutEvent(eventName, jsonPayload)
    }

    private fun fanOutEvent(eventName: String, jsonPayload: String) {
      val targets = synchronized(instancesLock) {
        liveInstances.removeAll { it.get() == null }
        liveInstances.mapNotNull { it.get() }
      }
      for (target in targets) {
        target.emitEvent(eventName, jsonPayload)
      }
    }

    private fun deliverUiEvent(eventName: String, jsonPayload: String) {
      when (eventName) {
        EVENT_SCREEN_ACTION_REQUESTED -> {
          val name = trimmedActionName(jsonPayload) ?: return
          val target = synchronized(instancesLock) {
            val owner = actionOwners[name]?.get()
            if (owner == null) {
              actionOwners.remove(name)
            }
            owner
          }
          target?.emitEvent(eventName, jsonPayload)
        }
        EVENT_SCREEN_PERMISSION_REQUESTED -> {
          val target = synchronized(instancesLock) {
            val owner = permissionOwner?.get()
            if (owner == null) {
              permissionOwner = null
            }
            owner
          }
          target?.emitEvent(eventName, jsonPayload)
        }
        EVENT_SCREEN_URL_OPEN_REQUESTED -> {
          val target = synchronized(instancesLock) {
            val owner = urlOpenerOwner?.get()
            if (owner == null) {
              urlOpenerOwner = null
            }
            owner
          }
          target?.emitEvent(eventName, jsonPayload)
        }
        else -> fanOutEvent(eventName, jsonPayload)
      }
    }

    private fun prepareOwnershipCall(
      method: String,
      payload: String,
      caller: AppactorReactNativeModule,
    ): OwnershipDecision = when (method) {
      "register_screen_action" -> {
        val name = trimmedActionName(payload) ?: return OwnershipDecision.FORWARD
        synchronized(instancesLock) {
          actionOwners[name] = WeakReference(caller)
        }
        OwnershipDecision(false, ClaimKind.ACTION, name)
      }
      "unregister_screen_action" -> {
        val name = trimmedActionName(payload) ?: return OwnershipDecision.FORWARD
        synchronized(instancesLock) {
          val owner = actionOwners[name]?.get()
          if (owner != null && owner !== caller) {
            return OwnershipDecision.SHORT_CIRCUIT
          }
          actionOwners.remove(name)
        }
        OwnershipDecision.FORWARD
      }
      "set_permission_handler_enabled" -> {
        val enabled = boolFlag("enabled", payload) ?: return OwnershipDecision.FORWARD
        synchronized(instancesLock) {
          if (enabled) {
            permissionOwner = WeakReference(caller)
            return OwnershipDecision(false, ClaimKind.PERMISSION, null)
          }
          val owner = permissionOwner?.get()
          if (owner != null && owner !== caller) {
            return OwnershipDecision.SHORT_CIRCUIT
          }
          permissionOwner = null
        }
        OwnershipDecision.FORWARD
      }
      "set_url_opener_enabled" -> {
        val enabled = boolFlag("enabled", payload) ?: return OwnershipDecision.FORWARD
        synchronized(instancesLock) {
          if (enabled) {
            urlOpenerOwner = WeakReference(caller)
            return OwnershipDecision(false, ClaimKind.URL_OPENER, null)
          }
          val owner = urlOpenerOwner?.get()
          if (owner != null && owner !== caller) {
            return OwnershipDecision.SHORT_CIRCUIT
          }
          urlOpenerOwner = null
        }
        OwnershipDecision.FORWARD
      }
      "set_identity_token_provider_enabled" -> {
        val enabled = boolFlag("enabled", payload) ?: return OwnershipDecision.FORWARD
        synchronized(instancesLock) {
          if (enabled) {
            identityTokenProviderOwner = WeakReference(caller)
            return OwnershipDecision(false, ClaimKind.IDENTITY_TOKEN_PROVIDER, null)
          }
          val owner = identityTokenProviderOwner?.get()
          if (owner != null && owner !== caller) {
            return OwnershipDecision.SHORT_CIRCUIT
          }
          identityTokenProviderOwner = null
        }
        OwnershipDecision.FORWARD
      }
      else -> OwnershipDecision.FORWARD
    }

    private fun finishOwnershipCall(
      decision: OwnershipDecision,
      caller: AppactorReactNativeModule,
      response: String,
    ) {
      if (decision.claimKind == ClaimKind.NONE || !isErrorEnvelope(response)) {
        return
      }
      synchronized(instancesLock) {
        when (decision.claimKind) {
          ClaimKind.ACTION -> {
            val name = decision.actionName ?: return
            if (actionOwners[name]?.get() === caller) {
              actionOwners.remove(name)
            }
          }
          ClaimKind.PERMISSION -> {
            if (permissionOwner?.get() === caller) {
              permissionOwner = null
            }
          }
          ClaimKind.URL_OPENER -> {
            if (urlOpenerOwner?.get() === caller) {
              urlOpenerOwner = null
            }
          }
          ClaimKind.IDENTITY_TOKEN_PROVIDER -> {
            if (identityTokenProviderOwner?.get() === caller) {
              identityTokenProviderOwner = null
            }
          }
          ClaimKind.NONE -> Unit
        }
      }
    }

    private fun parseJsonObject(json: String): JSONObject? = try {
      JSONObject(json)
    } catch (_: JSONException) {
      null
    }

    private fun trimmedActionName(json: String): String? {
      val obj = parseJsonObject(json) ?: return null
      val raw = obj.opt("name") as? String ?: return null
      return raw.trim().takeIf { it.isNotEmpty() }
    }

    private fun boolFlag(key: String, json: String): Boolean? {
      val obj = parseJsonObject(json) ?: return null
      val raw = obj.opt(key)
      return if (raw is Boolean) raw else null
    }

    private fun isErrorEnvelope(response: String): Boolean {
      val obj = parseJsonObject(response) ?: return false
      return obj.has("error") && !obj.isNull("error")
    }

    internal val uiMethods: Set<String> = setOf(
      "get_ui_bridge_info",
      "check_ui_capabilities",
      "configure_ui",
      "preload_placement",
      "present_placement",
      "present_preview",
      "dismiss_screen",
      "register_screen_action",
      "unregister_screen_action",
      "complete_screen_action",
      "set_permission_handler_enabled",
      "complete_permission_request",
      "set_url_opener_enabled",
      "complete_url_open",
      "recover_presentation",
    )
  }
}
