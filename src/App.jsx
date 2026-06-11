import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import { LEVELS, getLevelProgress, saveLevelProgress } from './game/levels'
import { simulate } from './game/engine'
import { renderGame, screenToCanvas } from './game/renderer'
import { useGameLoop } from './hooks/useGameLoop'
import { TouchManager, SCALE_MIN, SCALE_MAX } from './game/touchManager'
import { clamp } from './game/utils'
import StartScreen from './components/StartScreen'
import LevelSelect from './components/LevelSelect'
import Toolbar from './components/Toolbar'
import LevelInfo from './components/LevelInfo'

function App() {
  const [screen, setScreen] = useState('start')
  const [levelId, setLevelId] = useState(1)
  const [placedObjects, setPlacedObjects] = useState([])
  const [selectedTool, setSelectedTool] = useState(null)
  const [selectedObjectId, setSelectedObjectId] = useState(null)
  const [rayPaths, setRayPaths] = useState([])
  const [activatedTargets, setActivatedTargets] = useState([])
  const [won, setWon] = useState(false)
  const [showHint, setShowHint] = useState(false)
  const [progress, setProgress] = useState(getLevelProgress())
  const [viewTransform, setViewTransform] = useState({ scale: 1, offsetX: 0, offsetY: 0 })
  const [undoHistory, setUndoHistory] = useState([])
  const [isDragging, setIsDragging] = useState(false)

  const canvasRef = useRef(null)
  const timeRef = useRef(0)
  const touchManagerRef = useRef(null)
  const dragStartRef = useRef(null)
  const panStartRef = useRef(null)
  const pendingPlacedRef = useRef(null)
  const pendingViewRef = useRef(null)
  const placedObjectsRef = useRef(placedObjects)
  const viewTransformRef = useRef(viewTransform)
  const selectedToolRef = useRef(selectedTool)
  const wonRef = useRef(won)
  const undoHistoryRef = useRef(undoHistory)
  const isDraggingRef = useRef(isDragging)

  const level = LEVELS.find(l => l.id === levelId) || LEVELS[0]

  useEffect(() => { placedObjectsRef.current = placedObjects; }, [placedObjects])
  useEffect(() => { viewTransformRef.current = viewTransform; }, [viewTransform])
  useEffect(() => { selectedToolRef.current = selectedTool; }, [selectedTool])
  useEffect(() => { wonRef.current = won; }, [won])
  useEffect(() => { undoHistoryRef.current = undoHistory; }, [undoHistory])
  useEffect(() => { isDraggingRef.current = isDragging; }, [isDragging])

  const pushUndoSnapshot = useCallback(() => {
    const snapshot = {
      placedObjects: JSON.parse(JSON.stringify(placedObjectsRef.current)),
      viewTransform: { ...viewTransformRef.current },
    }
    setUndoHistory(prev => [...prev, snapshot].slice(-50))
  }, [])

  const handleUndo = useCallback(() => {
    if (undoHistoryRef.current.length === 0) return
    setUndoHistory(prev => {
      const newHistory = [...prev]
      const lastState = newHistory.pop()
      if (lastState) {
        if (lastState.placedObjects) {
          setPlacedObjects(lastState.placedObjects)
        }
        if (lastState.viewTransform) {
          setViewTransform({ ...lastState.viewTransform })
        }
      }
      return newHistory
    })
    setSelectedObjectId(null)
  }, [])

  const getCanvasPoint = useCallback((x, y) => {
    return {
      x: (x - viewTransform.offsetX) / viewTransform.scale,
      y: (y - viewTransform.offsetY) / viewTransform.scale,
    }
  }, [viewTransform])

  const hitTest = useCallback((x, y) => {
    const allObjs = [
      ...placedObjects,
      ...(level.fixedMirrors || []),
      ...(level.fixedPrisms || []),
      ...(level.fixedSplitters || []),
      ...(level.fixedFilters || []),
      ...(level.fixedPortals || []),
    ]
    return allObjs.find(obj => {
      const dist = Math.sqrt((obj.x - x) ** 2 + (obj.y - y) ** 2)
      return dist < 30
    }) || null
  }, [placedObjects, level])

  // Simulate ray tracing whenever level or placed objects change
  useEffect(() => {
    if (screen !== 'game') return
    const result = simulate(level, placedObjects)
    setRayPaths(result.paths)
    setActivatedTargets(result.activatedTargets)

    const targetIds = (level.targets || []).map(t => t.id)
    const allActivated = targetIds.length > 0 && targetIds.every(id => result.activatedTargets.includes(id))
    if (allActivated && !won) {
      setWon(true)
      const newProgress = {
        ...progress,
        completed: Array.from(new Set([...progress.completed, levelId])),
        current: Math.max(progress.current, levelId + 1),
      }
      setProgress(newProgress)
      saveLevelProgress(newProgress)
    }
  }, [level, placedObjects, screen, won, levelId, progress])

  // Canvas rendering loop
  useGameLoop(useCallback((time) => {
    if (screen !== 'game') return
    timeRef.current = time
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    renderGame(ctx, level, placedObjects, rayPaths, selectedObjectId, time, viewTransform)
  }, [screen, level, placedObjects, rayPaths, selectedObjectId, viewTransform]))

  const handleCanvasClick = useCallback((e) => {
    if (won || isDragging) return
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const screenX = (e.clientX - rect.left) * (canvas.width / rect.width)
    const screenY = (e.clientY - rect.top) * (canvas.height / rect.height)
    const point = getCanvasPoint(screenX, screenY)

    // Check if clicked on an existing placed object
    const clickedObj = placedObjects.find(obj => {
      const dist = Math.sqrt((obj.x - point.x) ** 2 + (obj.y - point.y) ** 2)
      return dist < 30
    })

    if (clickedObj) {
      setSelectedObjectId(clickedObj.id)
      setSelectedTool(null)
      return
    }

    // Check if clicked on fixed object
    const allFixed = [
      ...(level.fixedMirrors || []),
      ...(level.fixedPrisms || []),
      ...(level.fixedSplitters || []),
      ...(level.fixedFilters || []),
      ...(level.fixedPortals || []),
    ]
    const clickedFixed = allFixed.find(obj => {
      const dist = Math.sqrt((obj.x - point.x) ** 2 + (obj.y - point.y) ** 2)
      return dist < 30
    })

    if (clickedFixed) {
      setSelectedObjectId(clickedFixed.id)
      setSelectedTool(null)
      return
    }

    // Place new object if tool selected
    if (selectedTool) {
      const invItem = (level.inventory || []).find(i => i.type === selectedTool)
      if (!invItem) return

      const placedCount = placedObjects.filter(o => o.type === selectedTool).length
      if (placedCount >= invItem.count) return

      const newObj = {
        id: `placed_${selectedTool}_${Date.now()}`,
        type: selectedTool,
        x: point.x,
        y: point.y,
        angle: 0,
        filterColor: invItem.filterColor,
        length: 80,
      }
      const snapshot = {
        placedObjects: JSON.parse(JSON.stringify(placedObjects)),
        viewTransform: { ...viewTransform },
      }
      setUndoHistory(prev => [...prev, snapshot].slice(-50))
      setPlacedObjects([...placedObjects, newObj])
      setSelectedObjectId(newObj.id)
    } else {
      setSelectedObjectId(null)
    }
  }, [won, isDragging, canvasRef, placedObjects, level, selectedTool, getCanvasPoint, viewTransform])

  const handleTap = useCallback(({ x, y }) => {
    if (wonRef.current) return

    const allObjs = [
      ...placedObjectsRef.current,
      ...(level.fixedMirrors || []),
      ...(level.fixedPrisms || []),
      ...(level.fixedSplitters || []),
      ...(level.fixedFilters || []),
      ...(level.fixedPortals || []),
    ]
    const clickedObj = allObjs.find(obj => {
      const dist = Math.sqrt((obj.x - x) ** 2 + (obj.y - y) ** 2)
      return dist < 30
    }) || null

    if (clickedObj) {
      setSelectedObjectId(clickedObj.id)
      setSelectedTool(null)
      return
    }

    const currentTool = selectedToolRef.current
    if (currentTool) {
      const invItem = (level.inventory || []).find(i => i.type === currentTool)
      if (!invItem) return

      const placedCount = placedObjectsRef.current.filter(o => o.type === currentTool).length
      if (placedCount >= invItem.count) return

      const newObj = {
        id: `placed_${currentTool}_${Date.now()}`,
        type: currentTool,
        x,
        y,
        angle: 0,
        filterColor: invItem.filterColor,
        length: 80,
      }
      const snapshot = {
        placedObjects: JSON.parse(JSON.stringify(placedObjectsRef.current)),
        viewTransform: { ...viewTransformRef.current },
      }
      setUndoHistory(prev => [...prev, snapshot].slice(-50))
      setPlacedObjects([...placedObjectsRef.current, newObj])
      setSelectedObjectId(newObj.id)
    } else {
      setSelectedObjectId(null)
    }
  }, [level])

  const handleDragStart = useCallback(({ x, y, target, isPan }) => {
    if (wonRef.current) return
    setIsDragging(true)

    if (isPan) {
      const vt = viewTransformRef.current
      panStartRef.current = {
        x,
        y,
        offsetX: vt.offsetX,
        offsetY: vt.offsetY,
      }
      pendingViewRef.current = { ...vt }
    } else if (target) {
      const isPlaced = placedObjectsRef.current.some(o => o.id === target.id)
      if (isPlaced) {
        setSelectedObjectId(target.id)
        setSelectedTool(null)
        dragStartRef.current = {
          targetId: target.id,
          startX: target.x,
          startY: target.y,
          touchStartX: x,
          touchStartY: y,
        }
        pendingPlacedRef.current = JSON.parse(JSON.stringify(placedObjectsRef.current))
      }
    }
  }, [])

  const handleDragMove = useCallback(({ x, y, dx, dy, target, isPan }) => {
    if (!isDraggingRef.current) return

    if (isPan && panStartRef.current) {
      const vt = viewTransformRef.current
      const newOffsetX = panStartRef.current.offsetX + (x - panStartRef.current.x) * vt.scale
      const newOffsetY = panStartRef.current.offsetY + (y - panStartRef.current.y) * vt.scale
      setViewTransform({
        ...vt,
        offsetX: newOffsetX,
        offsetY: newOffsetY,
      })
    } else if (dragStartRef.current && pendingPlacedRef.current) {
      const targetId = dragStartRef.current.targetId
      const deltaX = x - dragStartRef.current.touchStartX
      const deltaY = y - dragStartRef.current.touchStartY
      const newPlaced = pendingPlacedRef.current.map(obj => {
        if (obj.id === targetId) {
          return {
            ...obj,
            x: dragStartRef.current.startX + deltaX,
            y: dragStartRef.current.startY + deltaY,
          }
        }
        return obj
      })
      setPlacedObjects(newPlaced)
    }
  }, [])

  const clearAllGestureState = useCallback(() => {
    setIsDragging(false)
    dragStartRef.current = null
    panStartRef.current = null
    pendingPlacedRef.current = null
    pendingViewRef.current = null
  }, [])

  const handleDragEnd = useCallback(({ target, cancelled, isPan }) => {
    if (panStartRef.current && pendingViewRef.current) {
      if (cancelled) {
        setViewTransform({ ...pendingViewRef.current })
      } else {
        const snapshot = {
          placedObjects: JSON.parse(JSON.stringify(placedObjectsRef.current)),
          viewTransform: { ...pendingViewRef.current },
        }
        setUndoHistory(prev => [...prev, snapshot].slice(-50))
      }
    }

    if (pendingPlacedRef.current && !panStartRef.current) {
      if (cancelled) {
        setPlacedObjects(JSON.parse(JSON.stringify(pendingPlacedRef.current)))
      } else if (dragStartRef.current) {
        const snapshot = {
          placedObjects: JSON.parse(JSON.stringify(pendingPlacedRef.current)),
          viewTransform: { ...viewTransformRef.current },
        }
        setUndoHistory(prev => [...prev, snapshot].slice(-50))
      }
    }

    clearAllGestureState()
  }, [clearAllGestureState])

  const handleRotateStart = useCallback(({ x, y, target }) => {
    if (wonRef.current) return
    if (target) {
      const isPlaced = placedObjectsRef.current.some(o => o.id === target.id)
      if (isPlaced) {
        setSelectedObjectId(target.id)
        setSelectedTool(null)
        dragStartRef.current = {
          targetId: target.id,
          startAngle: target.angle,
          totalDelta: 0,
        }
        pendingPlacedRef.current = JSON.parse(JSON.stringify(placedObjectsRef.current))
        setIsDragging(true)
      }
    }
  }, [])

  const handleRotateMove = useCallback(({ deltaAngle, angle, target }) => {
    if (!dragStartRef.current || !pendingPlacedRef.current) return

    dragStartRef.current.totalDelta = (dragStartRef.current.totalDelta || 0) + deltaAngle

    const targetId = dragStartRef.current.targetId
    const startAngle = dragStartRef.current.startAngle
    const newPlaced = pendingPlacedRef.current.map(obj => {
      if (obj.id === targetId) {
        return {
          ...obj,
          angle: startAngle + dragStartRef.current.totalDelta,
        }
      }
      return obj
    })
    setPlacedObjects(newPlaced)
  }, [])

  const handleRotateEnd = useCallback(({ cancelled }) => {
    if (pendingPlacedRef.current) {
      if (cancelled) {
        setPlacedObjects(JSON.parse(JSON.stringify(pendingPlacedRef.current)))
      } else if (dragStartRef.current) {
        const snapshot = {
          placedObjects: JSON.parse(JSON.stringify(pendingPlacedRef.current)),
          viewTransform: { ...viewTransformRef.current },
        }
        setUndoHistory(prev => [...prev, snapshot].slice(-50))
      }
    }
    clearAllGestureState()
  }, [clearAllGestureState])

  const handlePinchStart = useCallback(({ x, y, scale }) => {
    const vt = viewTransformRef.current
    panStartRef.current = {
      x,
      y,
      offsetX: vt.offsetX,
      offsetY: vt.offsetY,
      scale: vt.scale,
      initialPinchScale: scale,
    }
    pendingViewRef.current = { ...vt }
  }, [])

  const handlePinchMove = useCallback(({ x, y, deltaScale }) => {
    if (!panStartRef.current) return

    const newScale = clamp(panStartRef.current.scale + deltaScale, SCALE_MIN, SCALE_MAX)

    setViewTransform({
      scale: newScale,
      offsetX: x * newScale - x * panStartRef.current.scale + panStartRef.current.offsetX,
      offsetY: y * newScale - y * panStartRef.current.scale + panStartRef.current.offsetY,
    })
  }, [])

  const handlePinchEnd = useCallback(({ cancelled }) => {
    if (pendingViewRef.current && panStartRef.current) {
      if (cancelled) {
        setViewTransform({ ...pendingViewRef.current })
      } else {
        const snapshot = {
          placedObjects: JSON.parse(JSON.stringify(placedObjectsRef.current)),
          viewTransform: { ...pendingViewRef.current },
        }
        setUndoHistory(prev => [...prev, snapshot].slice(-50))
      }
    }
    clearAllGestureState()
  }, [clearAllGestureState])

  const handleRotate = useCallback(() => {
    if (!selectedObjectId) return
    const snapshot = {
      placedObjects: JSON.parse(JSON.stringify(placedObjects)),
      viewTransform: { ...viewTransform },
    }
    setUndoHistory(prev => [...prev, snapshot].slice(-50))
    const newPlaced = placedObjects.map(obj => {
      if (obj.id === selectedObjectId) {
        return { ...obj, angle: obj.angle + Math.PI / 12 }
      }
      return obj
    })
    setPlacedObjects(newPlaced)
  }, [selectedObjectId, placedObjects, viewTransform])

  const handleDelete = useCallback(() => {
    if (!selectedObjectId) return
    const snapshot = {
      placedObjects: JSON.parse(JSON.stringify(placedObjects)),
      viewTransform: { ...viewTransform },
    }
    setUndoHistory(prev => [...prev, snapshot].slice(-50))
    const newPlaced = placedObjects.filter(obj => obj.id !== selectedObjectId)
    setPlacedObjects(newPlaced)
    setSelectedObjectId(null)
  }, [selectedObjectId, placedObjects, viewTransform])

  const handleReset = useCallback(() => {
    const snapshot = {
      placedObjects: JSON.parse(JSON.stringify(placedObjects)),
      viewTransform: { ...viewTransform },
    }
    setUndoHistory(prev => [...prev, snapshot].slice(-50))
    setPlacedObjects([])
    setSelectedObjectId(null)
    setWon(false)
    setShowHint(false)
    setViewTransform({ scale: 1, offsetX: 0, offsetY: 0 })
  }, [placedObjects, viewTransform])

  const handleResetView = useCallback(() => {
    const snapshot = {
      placedObjects: JSON.parse(JSON.stringify(placedObjectsRef.current)),
      viewTransform: { ...viewTransformRef.current },
    }
    setUndoHistory(prev => [...prev, snapshot].slice(-50))
    setViewTransform({ scale: 1, offsetX: 0, offsetY: 0 })
  }, [])

  // Initialize touch manager - only create once when canvas is available, set callbacks immediately
  useEffect(() => {
    if (screen !== 'game') return
    const canvas = canvasRef.current
    if (!canvas) return

    const getCanvasPointLocal = (x, y) => {
      const vt = viewTransformRef.current
      return {
        x: (x - vt.offsetX) / vt.scale,
        y: (y - vt.offsetY) / vt.scale,
      }
    }

    const hitTestLocal = (x, y) => {
      const allObjs = [
        ...placedObjectsRef.current,
        ...(level.fixedMirrors || []),
        ...(level.fixedPrisms || []),
        ...(level.fixedSplitters || []),
        ...(level.fixedFilters || []),
        ...(level.fixedPortals || []),
      ]
      return allObjs.find(obj => {
        const dist = Math.sqrt((obj.x - x) ** 2 + (obj.y - y) ** 2)
        return dist < 30
      }) || null
    }

    const touchManager = new TouchManager({
      getCanvasPoint: getCanvasPointLocal,
      hitTest: hitTestLocal,
      onTap: handleTap,
      onDragStart: handleDragStart,
      onDragMove: handleDragMove,
      onDragEnd: handleDragEnd,
      onRotateStart: handleRotateStart,
      onRotateMove: handleRotateMove,
      onRotateEnd: handleRotateEnd,
      onPinchStart: handlePinchStart,
      onPinchMove: handlePinchMove,
      onPinchEnd: handlePinchEnd,
      onUndo: handleUndo,
    })
    touchManager.attach(canvas)
    touchManagerRef.current = touchManager

    return () => {
      touchManager.detach()
      touchManagerRef.current = null
    }
  }, [screen, level, handleTap, handleDragStart, handleDragMove, handleDragEnd,
      handleRotateStart, handleRotateMove, handleRotateEnd,
      handlePinchStart, handlePinchMove, handlePinchEnd, handleUndo])

  // Keyboard shortcuts
  useEffect(() => {
    if (screen !== 'game') return
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        e.preventDefault()
        handleUndo()
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault()
        handleRotate()
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        handleDelete()
      }
      if (e.key === 'Escape') {
        setSelectedObjectId(null)
        setSelectedTool(null)
      }
      if (e.key === 'h' || e.key === 'H') {
        setShowHint(prev => !prev)
      }
      if (e.key === '0') {
        e.preventDefault()
        handleResetView()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [screen, handleUndo, handleRotate, handleDelete, handleResetView])

  // Reset view transform when level changes
  useEffect(() => {
    setViewTransform({ scale: 1, offsetX: 0, offsetY: 0 })
    setUndoHistory([])
    setSelectedObjectId(null)
    setSelectedTool(null)
  }, [levelId])

  const startLevel = (id) => {
    setLevelId(id)
    setPlacedObjects([])
    setSelectedObjectId(null)
    setSelectedTool(null)
    setWon(false)
    setShowHint(false)
    setScreen('game')
  }

  if (screen === 'start') {
    return <StartScreen onStart={() => setScreen('levels')} />
  }

  if (screen === 'levels') {
    return <LevelSelect progress={progress} onSelect={startLevel} onBack={() => setScreen('start')} />
  }

  return (
    <div className="h-screen w-screen flex flex-col bg-game-bg overflow-hidden">
      <LevelInfo
        level={level}
        activatedCount={activatedTargets.length}
        totalTargets={(level.targets || []).length}
        won={won}
        onBack={() => setScreen('levels')}
        onReset={handleReset}
        onHint={() => setShowHint(!showHint)}
      />

      <div className="flex-1 flex overflow-hidden">
        <Toolbar
          inventory={level.inventory || []}
          selectedTool={selectedTool}
          onSelectTool={setSelectedTool}
          placedCounts={placedObjects.reduce((acc, obj) => {
            acc[obj.type] = (acc[obj.type] || 0) + 1
            return acc
          }, {})}
        />

        <div className="flex-1 flex items-center justify-center p-4 relative">
          <canvas
            ref={canvasRef}
            width={level.width}
            height={level.height}
            onClick={handleCanvasClick}
            className="canvas-container cursor-crosshair max-w-full max-h-full touch-none"
            style={{ aspectRatio: `${level.width}/${level.height}` }}
          />

          {showHint && (
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 bg-panel-bg border border-panel-border px-6 py-3 rounded-lg shadow-lg max-w-xl text-center slide-in">
              <p className="text-sm text-gray-300">
                {Array.isArray(level.hints) ? level.hints[0] : level.hints}
              </p>
            </div>
          )}

          <div className="absolute bottom-4 left-4 flex gap-2">
            <button
              onClick={handleUndo}
              disabled={undoHistory.length === 0}
              className="px-3 py-2 bg-panel-bg border border-panel-border rounded-lg text-xs text-white hover:bg-gray-700 disabled:opacity-30 disabled:cursor-not-allowed transition"
            >
              ↶ 撤销
            </button>
            <button
              onClick={handleResetView}
              className="px-3 py-2 bg-panel-bg border border-panel-border rounded-lg text-xs text-white hover:bg-gray-700 transition"
            >
              ⟳ 重置视图
            </button>
            <div className="px-3 py-2 bg-panel-bg border border-panel-border rounded-lg text-xs text-gray-400">
              {Math.round(viewTransform.scale * 100)}%
            </div>
          </div>

          {won && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/60 z-50">
              <div className="bg-panel-bg border-2 border-laser-green rounded-2xl p-8 text-center shadow-2xl animate-pulse-glow">
                <h2 className="text-3xl font-bold text-laser-green mb-2">关卡完成！</h2>
                <p className="text-gray-400 mb-6">你成功点亮了所有目标</p>
                <div className="flex gap-4 justify-center">
                  <button
                    onClick={() => setScreen('levels')}
                    className="px-6 py-2 rounded-lg bg-panel-border hover:bg-gray-600 text-white transition"
                  >
                    关卡选择
                  </button>
                  {levelId < LEVELS.length && (
                    <button
                      onClick={() => startLevel(levelId + 1)}
                      className="px-6 py-2 rounded-lg bg-laser-green hover:bg-green-500 text-black font-semibold transition"
                    >
                      下一关
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {selectedObjectId && (
            <div className="absolute top-4 right-4 bg-panel-bg border border-panel-border rounded-lg p-3 text-xs text-gray-400">
              <p>选中物体</p>
              <p className="text-white mt-1">R 旋转 | Delete 删除</p>
              <p className="text-gray-500 mt-1">触屏: 拖拽移动 | 双指旋转</p>
            </div>
          )}

          {!selectedObjectId && !selectedTool && (
            <div className="absolute bottom-20 left-1/2 -translate-x-1/2 text-xs text-gray-500 text-center pointer-events-none">
              <p>单指拖拽: 移动画布 | 双指捏合: 缩放</p>
              <p>向下滑动: 撤销操作 | 长按拖拽: 移动元件</p>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

export default App
