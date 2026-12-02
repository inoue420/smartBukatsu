package expo.modules.youtubebackgroundupload

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PersistableBundle
import android.os.PowerManager
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection
import org.json.JSONObject

class YoutubeBackgroundUploadModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("YoutubeBackgroundUpload")

    AsyncFunction("send") { uri: String, location: String, token: String, mime: String,
                            offset: Double, size: Double, deadline: Double, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("ERR_YOUTUBE_TRANSFER", "アプリの状態を確認できません。", null)
      } else {
        YoutubeTransfer.start(context, uri, location, token, mime, offset.toLong(), size.toLong(),
          deadline.toLong(), promise)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pause") { YoutubeTransfer.pause() }.runOnQueue(Queues.MAIN)
    AsyncFunction("hasTransfer") { YoutubeTransfer.current != null }.runOnQueue(Queues.MAIN)
    AsyncFunction("progress") { YoutubeTransfer.current?.sent?.toDouble() ?: 0.0 }.runOnQueue(Queues.MAIN)
  }
}

private object YoutubeTransfer {
  private const val jobId = 8_621_001
  const val attemptId = "attemptId"
  const val notificationId = 8_621_002
  const val authorizationExpired = "ERR_YOUTUBE_AUTH_EXPIRED"
  private const val channelId = "youtube_background_upload"
  private val main = Handler(Looper.getMainLooper())
  var current: Attempt? = null
    private set

  fun start(context: Context, uri: String, location: String, token: String, mime: String,
            offset: Long, size: Long, deadline: Long, promise: Promise) {
    if (current != null) {
      promise.reject("ERR_YOUTUBE_TRANSFER", "前の送信の停止後に同じ投稿を再開してください。", null)
      return
    }
    val path = Uri.parse(uri).takeIf { it.scheme == "file" }?.path
    if (path == null || offset !in 0 until size || deadline <= System.currentTimeMillis() ||
      !Regex("^https://(?:www|upload|youtube)\\.googleapis\\.com/").containsMatchIn(location)) {
      promise.reject("ERR_YOUTUBE_TRANSFER", "送信ファイルまたは再開情報を確認できません。", null)
      return
    }
    val attempt = Attempt(context.applicationContext, File(path), location, token, mime, offset, size, deadline, promise)
    current = attempt
    try {
      if (Build.VERSION.SDK_INT >= 34) {
        val scheduler = requireNotNull(context.getSystemService(JobScheduler::class.java))
        val network = NetworkRequest.Builder()
          .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
          .build()
        val job = JobInfo.Builder(jobId, ComponentName(context, YoutubeUploadJobService::class.java))
          .setUserInitiated(true)
          .setRequiredNetwork(network)
          .setEstimatedNetworkBytes(0, size - offset)
          .setExtras(PersistableBundle().apply { putString(attemptId, attempt.id) })
          .build()
        check(scheduler.schedule(job) == JobScheduler.RESULT_SUCCESS)
      } else {
        val intent = Intent(context, YoutubeUploadForegroundService::class.java).putExtra(attemptId, attempt.id)
        check((if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
          else context.startService(intent)) != null)
      }
      val timeout = Runnable {
        if (current === attempt && !attempt.started) {
          if (Build.VERSION.SDK_INT >= 34) context.getSystemService(JobScheduler::class.java)?.cancel(jobId)
          finish(attempt, null, "認可の期限が切れました。", authorizationExpired)
        }
      }
      attempt.timeout = timeout
      main.postDelayed(timeout, (deadline - System.currentTimeMillis()).coerceAtLeast(0))
    } catch (_: Exception) {
      finish(attempt, null, "開発ビルドを開いた状態で同じ投稿を再開してください。")
    }
  }

  fun pause() {
    val attempt = current ?: return
    attempt.cancel("送信を一時停止しました。")
    if (!attempt.started) {
      if (Build.VERSION.SDK_INT >= 34) attempt.context.getSystemService(JobScheduler::class.java)?.cancel(jobId)
      finish(attempt, null, "送信を一時停止しました。")
    }
  }

  fun run(attempt: Attempt, network: Network? = null, onFinished: () -> Unit): Boolean {
    if (current !== attempt || attempt.started) return false
    attempt.started = true
    val generation = attempt.generation
    attempt.worker.execute {
      val result = try {
        attempt.transfer(network, generation)
      } catch (_: Exception) {
        TransferResult(message = "送信が中断されました。同じ投稿を再開してください。")
      }
      main.post {
        if (current !== attempt || generation != attempt.generation) return@post
        onFinished()
        finish(attempt, result.id, attempt.stopMessage ?: result.message, result.code)
      }
    }
    return true
  }

  private fun finish(attempt: Attempt, id: String?, message: String, code: String = "ERR_YOUTUBE_TRANSFER") {
    if (current !== attempt) return
    attempt.timeout?.let(main::removeCallbacks)
    current = null
    attempt.worker.shutdown()
    if (id != null) attempt.promise.resolve(id)
    else attempt.promise.reject(if (attempt.stopMessage != null) "ERR_YOUTUBE_TRANSFER" else code, message, null)
  }

  fun notification(context: Context, id: String?): Notification {
    val builder = if (Build.VERSION.SDK_INT >= 26) {
      val manager = requireNotNull(context.getSystemService(NotificationManager::class.java))
      manager.createNotificationChannel(NotificationChannel(channelId, "YouTubeへの動画送信",
        NotificationManager.IMPORTANCE_LOW))
      Notification.Builder(context, channelId)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(context)
    }
    builder.setSmallIcon(android.R.drawable.stat_sys_upload)
      .setContentTitle("YouTubeに動画を送信中")
      .setProgress(0, 0, true)
      .setOngoing(true)
    if (id != null) {
      val intent = Intent(context, YoutubeUploadPauseReceiver::class.java)
        .setData(Uri.fromParts("youtube-upload", id, null))
      val pause = PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE)
      builder.addAction(Notification.Action.Builder(null, "一時停止", pause).build())
    }
    return builder.build()
  }
}

private data class TransferResult(
  val id: String? = null, val message: String = "送信結果を確認できません。同じ投稿を再開してください。",
  val code: String = "ERR_YOUTUBE_TRANSFER"
)

private data class UploadResponse(
  val status: Int, val range: String?, val retryAfter: Long?, val videoId: String?
)

private class Attempt(
  val context: Context,
  private val file: File, private val location: String, private val token: String, private val mime: String,
  private val startOffset: Long, private val size: Long, val deadline: Long, val promise: Promise
) {
  val id: String = UUID.randomUUID().toString()
  val worker = Executors.newSingleThreadExecutor()
  @Volatile var generation = 0
    private set
  @Volatile var sent = 0L
    private set
  @Volatile var stopMessage: String? = null
    private set
  @Volatile private var connection: HttpsURLConnection? = null
  var timeout: Runnable? = null
  var started = false

  fun cancel(message: String) {
    if (stopMessage != null) return
    stopMessage = message
    interruptConnection()
  }

  fun waitForNetwork() {
    generation += 1
    started = false
    interruptConnection()
  }

  private fun interruptConnection() {
    connection?.let { request -> Thread({ request.disconnect() }, "YoutubeUploadCancel").start() }
  }

  private fun checkActive(currentGeneration: Int) {
    if (stopMessage != null || generation != currentGeneration) throw IOException()
  }

  fun transfer(network: Network?, currentGeneration: Int): TransferResult {
    var offset = startOffset
    var probe = currentGeneration > 0
    var retries = 0
    while (true) {
      checkActive(currentGeneration)
      if (System.currentTimeMillis() >= deadline) {
        return TransferResult(message = "認可の期限が切れました。", code = YoutubeTransfer.authorizationExpired)
      }
      if (!probe && (!file.isFile || file.length() != size)) {
        return TransferResult(message = "元の動画が端末にありません。YouTube Studioで投稿状況を確認してください。")
      }
      val response = try {
        request(network, currentGeneration, offset, probe)
      } catch (_: IOException) {
        null
      }
      val status = response?.status
      when (status) {
        200, 201 -> response?.videoId?.let { return TransferResult(id = it) }
        401 -> return TransferResult(message = "認可の期限が切れました。", code = YoutubeTransfer.authorizationExpired)
        404, 410 -> return TransferResult(message = "再開期限が切れています。YouTube Studioで投稿結果を確認してください。")
        308 -> if (probe) {
          val next = receivedOffset(response?.range)
          if (next != null && next in 0 until size) {
            if (next > offset) retries = 0
            offset = next
            sent = (offset - startOffset).coerceAtLeast(0)
            probe = false
            continue
          }
        }
        null, 429, 500, 502, 503, 504 -> Unit
        else -> return TransferResult()
      }
      retries += 1
      if (retries > 8) return TransferResult(message = "通信が回復しませんでした。同じ投稿を再開してください。")
      val delay = maxOf(1L shl minOf(6, retries - 1), response?.retryAfter ?: 0)
      if (delay > (deadline - System.currentTimeMillis()) / 1000) {
        if (response?.retryAfter != null) return TransferResult(message = "YouTubeが待機を求めています。時間をおいて同じ投稿を再開してください。")
        return TransferResult(message = "認可の期限が切れました。", code = YoutubeTransfer.authorizationExpired)
      }
      val until = android.os.SystemClock.elapsedRealtime() + delay * 1000
      while (android.os.SystemClock.elapsedRealtime() < until) {
        checkActive(currentGeneration)
        Thread.sleep(250)
      }
      probe = true
    }
  }

  private fun receivedOffset(range: String?): Long? {
    if (range == null) return 0
    val end = Regex("bytes=0-([0-9]+)").matchEntire(range)?.groupValues?.get(1)?.toLongOrNull() ?: return null
    return if (end < Long.MAX_VALUE) end + 1 else null
  }

  private fun request(network: Network?, currentGeneration: Int, offset: Long, probe: Boolean): UploadResponse {
    val url = URL(location)
    val request = (network?.openConnection(url) ?: url.openConnection()) as HttpsURLConnection
    connection = request
    try {
      checkActive(currentGeneration)
      request.instanceFollowRedirects = false
      request.connectTimeout = 15_000
      request.readTimeout = 30_000
      request.requestMethod = "PUT"
      request.doOutput = true
      request.setFixedLengthStreamingMode(if (probe) 0L else size - offset)
      request.setRequestProperty("Authorization", "Bearer " + token)
      request.setRequestProperty("Content-Type", mime)
      request.setRequestProperty("Content-Range", if (probe) "bytes */$size" else "bytes ${offset}-${size - 1}/${size}")
      if (probe) request.outputStream.close()
      else RandomAccessFile(file, "r").use { input ->
        input.seek(offset)
        var position = offset
        request.outputStream.use { output ->
          val buffer = ByteArray(64 * 1024)
          while (position < size) {
            checkActive(currentGeneration)
            val length = (size - position).coerceAtMost(buffer.size.toLong()).toInt()
            input.readFully(buffer, 0, length)
            output.write(buffer, 0, length)
            position += length
            sent = (position - startOffset).coerceAtLeast(0)
          }
        }
      }
      val status = request.responseCode
      val videoId = if (status == 200 || status == 201) {
        val body = ByteArray(256 * 1024)
        val count = request.inputStream.use { input ->
          var read = 0
          while (read < body.size) {
            val chunk = input.read(body, read, body.size - read)
            if (chunk == -1) break
            read += chunk
          }
          read
        }
        val id = runCatching { JSONObject(String(body, 0, count, Charsets.UTF_8)).optString("id") }.getOrNull()
        id?.takeIf { it.matches(Regex("[A-Za-z0-9_-]{11}")) }
      } else null
      return UploadResponse(status, request.getHeaderField("Range"),
        request.getHeaderField("Retry-After")?.toLongOrNull(), videoId)
    } finally {
      connection = null
      request.disconnect()
    }
  }
}

class YoutubeUploadJobService : JobService() {
  private var active: JobParameters? = null

  override fun onStartJob(params: JobParameters): Boolean {
    val attempt = YoutubeTransfer.current?.takeIf { it.id == params.extras.getString(YoutubeTransfer.attemptId) }
      ?: return false
    setNotification(params, YoutubeTransfer.notificationId, YoutubeTransfer.notification(this, attempt.id),
      JOB_END_NOTIFICATION_POLICY_REMOVE)
    active = params
    return YoutubeTransfer.run(attempt, params.network) {
      if (active === params) {
        active = null
        jobFinished(params, false)
      }
    }
  }

  override fun onStopJob(params: JobParameters): Boolean {
    if (active === params) {
      active = null
      val attempt = YoutubeTransfer.current
      if (params.stopReason == JobParameters.STOP_REASON_CONSTRAINT_CONNECTIVITY &&
        attempt != null && attempt.stopMessage == null && System.currentTimeMillis() < attempt.deadline) {
        attempt.waitForNetwork()
        return true
      }
      YoutubeTransfer.pause()
    }
    return false
  }
}

class YoutubeUploadForegroundService : Service() {
  private var active: Attempt? = null
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val id = intent?.getStringExtra(YoutubeTransfer.attemptId)
    startForeground(YoutubeTransfer.notificationId, YoutubeTransfer.notification(this, id))
    val attempt = YoutubeTransfer.current?.takeIf { it.id == id }
    if (attempt == null) {
      stopSelf(startId)
    } else if (!attempt.started) {
      val power = requireNotNull(getSystemService(PowerManager::class.java))
      wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:YoutubeUpload").apply {
        setReferenceCounted(false)
        acquire(24 * 60 * 60 * 1000L)
      }
      active = attempt
      YoutubeTransfer.run(attempt) {
        active = null
        releaseWakeLock()
        stopSelf(startId)
      }
    }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    if (active != null && active === YoutubeTransfer.current) YoutubeTransfer.pause()
    releaseWakeLock()
    super.onDestroy()
  }

  private fun releaseWakeLock() {
    wakeLock?.let { if (it.isHeld) it.release() }
    wakeLock = null
  }
}

class YoutubeUploadPauseReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val attempt = YoutubeTransfer.current ?: return
    if (attempt.id == intent.data?.schemeSpecificPart) YoutubeTransfer.pause()
  }
}
