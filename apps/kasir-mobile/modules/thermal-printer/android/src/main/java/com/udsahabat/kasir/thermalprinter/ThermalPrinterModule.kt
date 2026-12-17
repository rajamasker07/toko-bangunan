package com.udsahabat.kasir.thermalprinter

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import java.io.OutputStream
import java.util.UUID
import java.util.concurrent.Executors

private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")

class ThermalPrinterModule : Module() {
  private val ioExecutor = Executors.newSingleThreadExecutor()
  private var bluetoothSocket: BluetoothSocket? = null
  private var outputStream: OutputStream? = null
  private var connectedAddress: String? = null

  private fun getAdapter(): BluetoothAdapter? {
    val context = appContext.reactContext ?: return null
    val manager = context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    return manager?.adapter ?: BluetoothAdapter.getDefaultAdapter()
  }

  private fun hasConnectPermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
    return ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.BLUETOOTH_CONNECT
    ) == PackageManager.PERMISSION_GRANTED
  }

  private fun hasScanPermission(context: Context): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      return ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.BLUETOOTH_SCAN
      ) == PackageManager.PERMISSION_GRANTED
    }
    return ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.ACCESS_FINE_LOCATION
    ) == PackageManager.PERMISSION_GRANTED ||
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.ACCESS_COARSE_LOCATION
      ) == PackageManager.PERMISSION_GRANTED
  }

  @SuppressLint("MissingPermission")
  private fun deviceToMap(device: BluetoothDevice, bonded: Boolean): Map<String, Any> {
    return mapOf(
      "name" to (device.name?.takeIf { it.isNotBlank() } ?: "Printer Bluetooth"),
      "address" to (device.address ?: ""),
      "bonded" to bonded
    )
  }

  private fun closeSocketQuietly() {
    try {
      outputStream?.close()
    } catch (_: Throwable) {
    }
    try {
      bluetoothSocket?.close()
    } catch (_: Throwable) {
    }
    outputStream = null
    bluetoothSocket = null
    connectedAddress = null
  }

  @SuppressLint("MissingPermission")
  private fun connectBlocking(address: String): Boolean {
    val context = appContext.reactContext ?: throw IllegalStateException("Context tidak tersedia")
    if (!hasConnectPermission(context)) {
      throw SecurityException("Izin Bluetooth (BLUETOOTH_CONNECT) belum diberikan")
    }
    val adapter = getAdapter() ?: throw IllegalStateException("Adapter Bluetooth tidak tersedia")
    if (!adapter.isEnabled) {
      throw IllegalStateException("Bluetooth sedang nonaktif")
    }

    if (bluetoothSocket?.isConnected == true && connectedAddress.equals(address, ignoreCase = true)) {
      return true
    }

    closeSocketQuietly()
    if (adapter.isDiscovering) {
      adapter.cancelDiscovery()
    }

    val device = adapter.getRemoteDevice(address)
    var socket: BluetoothSocket? = null
    try {
      socket = device.createRfcommSocketToServiceRecord(SPP_UUID)
      socket.connect()
    } catch (primaryErr: IOException) {
      try {
        socket?.close()
      } catch (_: Throwable) {
      }
      // Fallback ke insecure RFCOMM socket untuk printer thermal generik
      socket = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
      socket.connect()
    }

    bluetoothSocket = socket
    outputStream = socket.outputStream
    connectedAddress = device.address
    return true
  }

  override fun definition() = ModuleDefinition {
    Name("ThermalPrinter")

    OnDestroy {
      closeSocketQuietly()
      ioExecutor.shutdownNow()
    }

    Function("isSupported") {
      getAdapter() != null
    }

    Function("isBluetoothEnabled") {
      getAdapter()?.isEnabled == true
    }

    Function("isConnected") {
      bluetoothSocket?.isConnected == true && connectedAddress != null
    }

    Function("getConnectedAddress") {
      if (bluetoothSocket?.isConnected == true) connectedAddress else null
    }

    @SuppressLint("MissingPermission")
    AsyncFunction("getPairedDevices") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("NO_CONTEXT", "Context Android tidak tersedia", null)
        return@AsyncFunction
      }
      if (!hasConnectPermission(context)) {
        promise.reject("NO_PERMISSION", "Izin Bluetooth belum diberikan", null)
        return@AsyncFunction
      }
      val adapter = getAdapter()
      if (adapter == null) {
        promise.resolve(emptyList<Map<String, Any>>())
        return@AsyncFunction
      }
      val devices = adapter.bondedDevices
        ?.map { deviceToMap(it, true) }
        ?.sortedBy { (it["name"] as? String ?: "").lowercase() }
        ?: emptyList()
      promise.resolve(devices)
    }

    @SuppressLint("MissingPermission")
    AsyncFunction("scanDevices") { timeoutMs: Int?, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("NO_CONTEXT", "Context Android tidak tersedia", null)
        return@AsyncFunction
      }
      if (!hasConnectPermission(context) || !hasScanPermission(context)) {
        promise.reject("NO_PERMISSION", "Izin scan Bluetooth belum diberikan", null)
        return@AsyncFunction
      }
      val adapter = getAdapter()
      if (adapter == null || !adapter.isEnabled) {
        promise.reject("BT_OFF", "Bluetooth tidak aktif", null)
        return@AsyncFunction
      }

      val found = LinkedHashMap<String, Map<String, Any>>()
      val mainHandler = Handler(Looper.getMainLooper())
      var settled = false

      lateinit var receiver: BroadcastReceiver
      val finishScan = {
        if (!settled) {
          settled = true
          try {
            context.unregisterReceiver(receiver)
          } catch (_: Throwable) {
          }
          try {
            if (adapter.isDiscovering) adapter.cancelDiscovery()
          } catch (_: Throwable) {
          }
          promise.resolve(found.values.toList())
        }
      }

      receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
          when (intent?.action) {
            BluetoothDevice.ACTION_FOUND -> {
              val device: BluetoothDevice? =
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                  intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
                } else {
                  @Suppress("DEPRECATION")
                  intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
                }
              val addr = device?.address
              if (device != null && !addr.isNullOrBlank()) {
                val isBonded = device.bondState == BluetoothDevice.BOND_BONDED
                found[addr] = deviceToMap(device, isBonded)
              }
            }
            BluetoothAdapter.ACTION_DISCOVERY_FINISHED -> {
              finishScan()
            }
          }
        }
      }

      val filter = IntentFilter().apply {
        addAction(BluetoothDevice.ACTION_FOUND)
        addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED)
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
      } else {
        context.registerReceiver(receiver, filter)
      }

      if (adapter.isDiscovering) {
        adapter.cancelDiscovery()
      }
      val started = adapter.startDiscovery()
      if (!started) {
        finishScan()
        return@AsyncFunction
      }

      val safeTimeout = (timeoutMs ?: 7000).coerceIn(2000, 15000).toLong()
      mainHandler.postDelayed({ finishScan() }, safeTimeout)
    }

    @SuppressLint("MissingPermission")
    AsyncFunction("pairDevice") { address: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.reject("NO_CONTEXT", "Context Android tidak tersedia", null)
        return@AsyncFunction
      }
      if (!hasConnectPermission(context)) {
        promise.reject("NO_PERMISSION", "Izin Bluetooth belum diberikan", null)
        return@AsyncFunction
      }
      val adapter = getAdapter()
      if (adapter == null || !adapter.isEnabled) {
        promise.reject("BT_OFF", "Bluetooth tidak aktif", null)
        return@AsyncFunction
      }

      val device = adapter.getRemoteDevice(address)
      if (device.bondState == BluetoothDevice.BOND_BONDED) {
        promise.resolve(true)
        return@AsyncFunction
      }

      val mainHandler = Handler(Looper.getMainLooper())
      var settled = false
      lateinit var receiver: BroadcastReceiver

      val finishBond = { ok: Boolean ->
        if (!settled) {
          settled = true
          try {
            context.unregisterReceiver(receiver)
          } catch (_: Throwable) {
          }
          promise.resolve(ok)
        }
      }

      receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
          if (intent?.action != BluetoothDevice.ACTION_BOND_STATE_CHANGED) return
          val changedDevice: BluetoothDevice? =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
              intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE, BluetoothDevice::class.java)
            } else {
              @Suppress("DEPRECATION")
              intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE)
            }
          if (changedDevice?.address != device.address) return
          val state = intent.getIntExtra(BluetoothDevice.EXTRA_BOND_STATE, BluetoothDevice.ERROR)
          if (state == BluetoothDevice.BOND_BONDED) {
            finishBond(true)
          } else if (state == BluetoothDevice.BOND_NONE) {
            finishBond(false)
          }
        }
      }

      val filter = IntentFilter(BluetoothDevice.ACTION_BOND_STATE_CHANGED)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
      } else {
        context.registerReceiver(receiver, filter)
      }

      if (adapter.isDiscovering) adapter.cancelDiscovery()
      val initiated = device.createBond()
      if (!initiated) {
        finishBond(false)
        return@AsyncFunction
      }

      mainHandler.postDelayed({ finishBond(device.bondState == BluetoothDevice.BOND_BONDED) }, 15000)
    }

    AsyncFunction("connect") { address: String, promise: Promise ->
      ioExecutor.execute {
        try {
          val ok = connectBlocking(address)
          promise.resolve(ok)
        } catch (err: Throwable) {
          closeSocketQuietly()
          promise.reject("CONNECT_FAILED", err.message ?: "Gagal terhubung ke printer Bluetooth", err)
        }
      }
    }

    AsyncFunction("disconnect") { promise: Promise ->
      ioExecutor.execute {
        closeSocketQuietly()
        promise.resolve(true)
      }
    }

    AsyncFunction("writeBase64") { address: String, base64Data: String, promise: Promise ->
      ioExecutor.execute {
        try {
          if (bluetoothSocket?.isConnected != true || !connectedAddress.equals(address, ignoreCase = true)) {
            connectBlocking(address)
          }
          val stream = outputStream ?: throw IOException("Stream printer belum siap")
          val bytes = Base64.decode(base64Data, Base64.DEFAULT)
          val chunkSize = 512
          var offset = 0
          while (offset < bytes.size) {
            val len = minOf(chunkSize, bytes.size - offset)
            stream.write(bytes, offset, len)
            stream.flush()
            offset += len
            if (offset < bytes.size) {
              Thread.sleep(15)
            }
          }
          promise.resolve(true)
        } catch (err: Throwable) {
          closeSocketQuietly()
          promise.reject("WRITE_FAILED", err.message ?: "Gagal mengirim data ke printer thermal", err)
        }
      }
    }
  }
}
