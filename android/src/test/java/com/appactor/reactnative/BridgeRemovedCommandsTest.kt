package com.appactor.reactnative

import com.appactor.plugin.AppActorPlugin
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.mockito.ArgumentCaptor
import org.mockito.Mockito

@OptIn(ExperimentalCoroutinesApi::class)
class BridgeRemovedCommandsTest {
  private val mainDispatcher = StandardTestDispatcher()
  private lateinit var module: AppactorReactNativeModule

  @Before
  fun setUp() {
    Dispatchers.setMain(mainDispatcher)
    val reactContext = Mockito.mock(ReactApplicationContext::class.java)
    Mockito.`when`(reactContext.applicationContext).thenReturn(reactContext)
    module = AppactorReactNativeModule(reactContext).apply {
      postToUiThread = { runnable -> runnable.run() }
    }
  }

  @After
  fun tearDown() {
    module.invalidate()
    Dispatchers.resetMain()
  }

  @Test
  fun executeRejectsAllRemovedCommandsWith1003ThroughNativeRouter() {
    val removedMethods = listOf(
      "update_attribution",
      "set_push_token",
      "collect_iab_tcf_consent",
      "collect_attribution_from_url",
      "set_ad_consent",
      "enable_install_referrer",
    )

    val registered = AppActorPlugin.registeredMethods
    for (method in removedMethods) {
      assertFalse("Removed method $method must not be registered", registered.contains(method))
      val promise = Mockito.mock(Promise::class.java)
      module.execute(method, "{}", promise)
      mainDispatcher.scheduler.advanceUntilIdle()

      val captor = ArgumentCaptor.forClass(Any::class.java)
      Mockito.verify(promise).resolve(captor.capture())
      val response = captor.value as? String
      assertNotNull("Expected JSON envelope string for $method", response)
      assertTrue(
        "Expected code 1003 for $method, got: $response",
        Regex("\"code\"\\s*:\\s*1003").containsMatchIn(response!!),
      )
      assertTrue("Expected error envelope for $method, got: $response", response.contains("\"error\""))
      assertFalse("Unexpected success envelope for $method, got: $response", response.contains("\"success\""))
    }
  }

  @Test
  fun executeDispatchesIntegrationCommandsThroughNativeRouter() {
    val integrationCalls = listOf(
      "set_integration_consent" to """{"purpose":"attribution","decision":"granted"}""",
      "set_integration_identifier" to """{"identifier":"appsflyer_id","value":"af123"}""",
      "set_integration_identifiers" to """{"identifiers":{"appsflyer_id":"af123"}}""",
      "clear_integration_identifier" to """{"identifier":"appsflyer_id"}""",
      "collect_device_identifiers" to """{}""",
    )

    val registered = AppActorPlugin.registeredMethods
    for ((method, payload) in integrationCalls) {
      assertTrue("Integration method $method must be registered", registered.contains(method))
      val promise = Mockito.mock(Promise::class.java)
      module.execute(method, payload, promise)
      mainDispatcher.scheduler.advanceUntilIdle()

      val captor = ArgumentCaptor.forClass(Any::class.java)
      Mockito.verify(promise).resolve(captor.capture())
      val response = captor.value as? String
      assertNotNull("Expected JSON envelope string for $method", response)
      assertFalse(
        "Method $method must not return 1003, got: $response",
        Regex("\"code\"\\s*:\\s*1003").containsMatchIn(response!!),
      )
    }

    val disallowedPayloads = listOf(
      """{"identifier":"gps_adid","value":"123e4567-e89b-12d3-a456-426614174000"}""",
      """{"identifier":"meta_external_id","value":"srv_123"}""",
    )
    for (payload in disallowedPayloads) {
      val promise = Mockito.mock(Promise::class.java)
      module.execute("set_integration_identifier", payload, promise)
      mainDispatcher.scheduler.advanceUntilIdle()

      val captor = ArgumentCaptor.forClass(Any::class.java)
      Mockito.verify(promise).resolve(captor.capture())
      val response = captor.value as? String
      assertNotNull(response)
      assertTrue(
        "Expected code 1002 for $payload, got: $response",
        Regex("\"code\"\\s*:\\s*1002").containsMatchIn(response!!),
      )
    }
  }

  @Test
  fun executeResolvesGetSdkVersionFromNativeRouter() {
    val promise = Mockito.mock(Promise::class.java)
    module.execute("get_sdk_version", "{}", promise)
    mainDispatcher.scheduler.advanceUntilIdle()

    val captor = ArgumentCaptor.forClass(Any::class.java)
    Mockito.verify(promise).resolve(captor.capture())
    val response = captor.value as? String
    assertNotNull(response)
    assertTrue("Expected success envelope, got: $response", response!!.contains("\"success\""))
    assertFalse("Unexpected error envelope, got: $response", response.contains("\"error\""))
  }
}
