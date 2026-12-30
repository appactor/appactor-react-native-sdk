package appactorreactnative.example

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  /** Returns the name of the main component registered from JavaScript. */
  override fun getMainComponentName(): String = "AppactorReactNativeExample"

  /** Returns the [ReactActivityDelegate] for this activity. */
  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName)
}
