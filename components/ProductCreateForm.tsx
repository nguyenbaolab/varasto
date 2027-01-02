import { useEffect, useMemo, useState } from 'react'
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native'
import { useNavigation } from '@react-navigation/native'

import ImageViewerModal from './ImageViewerModal'
import ProductImage from './ProductImage'
import { useIsReadOnly } from '../stores/authStore'
import { useThemeStore } from '../stores/themeStore'
import { useWarehouseStore } from '../stores/warehouseStore'
import type { Product } from '../types'
import { pickImage, uploadProductImage } from '../utils/imageUtils'
import { normalizeText } from '../utils/textUtils'
import { tr, useLang } from '../utils/i18n'

const NEW_PRODUCT_CONFLICT_SENTINEL = '00000000-0000-0000-0000-000000000000'

type Props = {
  /** Text the user already typed while searching for the product. */
  initialName?: string
  saveLabel?: string
  onCancel: () => void
  onCreated: (product: Product) => void
}

/** The one form that creates a product. The caller provides the scroll view. */
export default function ProductCreateForm({ initialName = '', saveLabel = tr('Lưu'), onCancel, onCreated }: Props) {
  useLang()
  const navigation = useNavigation<any>()
  const { colors } = useThemeStore()
  const isReadOnly = useIsReadOnly()
  const {
    products,
    productCategoriesL1,
    productCategoriesL2,
    fetchCategories,
    addProduct,
    updateProductImage,
    checkBarcodeConflict,
    upsertProductBarcode,
    logBarcodeConflict,
    lookupProductByBarcode,
  } = useWarehouseStore()

  const [createName, setCreateName] = useState(initialName)
  const [createBarcode, setCreateBarcode] = useState('')
  const [createNotes, setCreateNotes] = useState('')
  const [createImageUri, setCreateImageUri] = useState<string | null>(null)
  const [createCategoryL1Id, setCreateCategoryL1Id] = useState<string | null>(null)
  const [createCategoryL2Id, setCreateCategoryL2Id] = useState<string | null>(null)
  const [showCreateCatL1, setShowCreateCatL1] = useState(false)
  const [showCreateCatL2, setShowCreateCatL2] = useState(false)
  const [isCreatingProduct, setIsCreatingProduct] = useState(false)
  const [isUploadingCreateImage, setIsUploadingCreateImage] = useState(false)
  const [existingProductWarning, setExistingProductWarning] = useState<string | null>(null)
  const [createBarcodeWarning, setCreateBarcodeWarning] = useState<string | null>(null)
  const [viewingImage, setViewingImage] = useState<string | null>(null)

  useEffect(() => {
    if (useWarehouseStore.getState().productCategoriesL1.length === 0) void fetchCategories()
  }, [fetchCategories])

  const createCategoryL2Options = useMemo(() => {
    if (!createCategoryL1Id) return []
    return productCategoriesL2.filter((c) => c.level1_id === createCategoryL1Id)
  }, [createCategoryL1Id, productCategoriesL2])

  const createNameSuggestions = useMemo(() => {
    const query = normalizeText(createName.trim())
    if (!query) return []
    return products.filter((p) => normalizeText(p.name).includes(query)).slice(0, 8)
  }, [products, createName])

  const createSaveBlocked = !!existingProductWarning || !!createBarcodeWarning

  function showCreateImageOptions() {
    const pick = async (source: 'camera' | 'library') => {
      const uri = await pickImage(source)
      if (uri) setCreateImageUri(uri)
    }

    const options = [tr('Chụp ảnh'), tr('Chọn từ thư viện'), tr('Hủy')]
    const cancelButtonIndex = 2

    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        { options, cancelButtonIndex },
        (buttonIndex) => {
          if (buttonIndex === 0) void pick('camera')
          else if (buttonIndex === 1) void pick('library')
        },
      )
    } else {
      Alert.alert(tr('Chọn ảnh'), undefined, [
        { text: tr('Chụp ảnh'), onPress: () => void pick('camera') },
        { text: tr('Chọn từ thư viện'), onPress: () => void pick('library') },
        { text: tr('Hủy'), style: 'cancel' },
      ])
    }
  }

  function openCreateBarcodeScanner() {
    navigation.navigate('BarcodeScanner', {
      mode: 'search',
      onScanFillBarcode: (barcode: string) => {
        void (async () => {
          const trimmed = barcode.trim()
          setCreateBarcode(trimmed)
          const lookup = await lookupProductByBarcode(trimmed)
          if (lookup) {
            setCreateBarcodeWarning(tr('Sản phẩm "{name}" đã có mã vạch này.', { name: lookup.product.name }))
          } else {
            setCreateBarcodeWarning(null)
          }
        })()
      },
    })
  }

  async function handleCreateProduct() {
    if (isReadOnly) return
    const trimmedName = createName.trim()
    if (!trimmedName) {
      Alert.alert(tr('Thiếu thông tin'), tr('Vui lòng nhập tên sản phẩm.'))
      return
    }
    if (existingProductWarning || createBarcodeWarning) return

    const trimmedBarcode = createBarcode.trim()
    if (trimmedBarcode) {
      const conflicting = await checkBarcodeConflict(trimmedBarcode, NEW_PRODUCT_CONFLICT_SENTINEL)
      if (conflicting) {
        Alert.alert(
          tr('Mã vạch đã tồn tại'),
          tr('Mã vạch "{trimmedBarcode}" đã thuộc về sản phẩm "{name}".', { trimmedBarcode, name: conflicting.name }),
          [{ text: 'OK' }],
        )
        void logBarcodeConflict(
          trimmedBarcode,
          NEW_PRODUCT_CONFLICT_SENTINEL,
          conflicting.id,
          trimmedName,
          conflicting.name,
        )
        return
      }
    }

    setIsCreatingProduct(true)
    const created = await addProduct({
      name: trimmedName,
      notes: createNotes.trim() || undefined,
      warning_days: 30,
      is_archived: false,
      category_level1_id: createCategoryL1Id ?? null,
      category_level2_id: createCategoryL1Id ? (createCategoryL2Id ?? null) : null,
    })

    if (!created) {
      setIsCreatingProduct(false)
      Alert.alert(tr('Lỗi'), tr('Không thể tạo sản phẩm mới.'))
      return
    }

    let product = created
    if (createImageUri) {
      try {
        setIsUploadingCreateImage(true)
        const url = await uploadProductImage(created.id, createImageUri)
        await updateProductImage(created.id, url)
        product = { ...created, image_url: url }
      } catch {
        Alert.alert(tr('Lưu ý'), tr('Tạo sản phẩm thành công nhưng không thể tải ảnh lên.'))
      } finally {
        setIsUploadingCreateImage(false)
      }
    }

    if (trimmedBarcode) {
      try {
        await upsertProductBarcode(created.id, trimmedBarcode)
      } catch {
        Alert.alert(tr('Lưu ý'), tr('Tạo sản phẩm thành công nhưng không thể lưu mã vạch.'))
      }
    }

    setIsCreatingProduct(false)
    onCreated(product)
  }

  return (
    <>
      <Text style={[styles.createModalTitle, { color: colors.text }]}>{tr('Tạo sản phẩm mới')}</Text>

      <Text style={[styles.createLabel, { color: colors.sub }]}>{tr('Tên sản phẩm *')}</Text>
      <Text style={[styles.createSearchNoteAbove, { color: colors.sub }]}>
        {tr('Quét mã / tra tên sản phẩm trước để kiểm tra đã có chưa')}
      </Text>
      <TextInput
        style={[styles.createInput, { backgroundColor: colors.bg, color: colors.text, borderColor: colors.border }]}
        value={createName}
        onChangeText={(text) => {
          setCreateName(text)
          setExistingProductWarning(null)
        }}
        placeholder={tr('Tên sản phẩm *')}
        placeholderTextColor={colors.sub}
        autoFocus
        maxLength={200}
      />
      {createName.trim().length > 0 && !existingProductWarning && createNameSuggestions.length > 0 && (
        <View style={[styles.createProductList, { borderColor: colors.border, backgroundColor: colors.bg }]}>
          {createNameSuggestions.map((product) => (
            <TouchableOpacity
              key={product.id}
              style={[styles.createProductRow, { borderBottomColor: colors.border }]}
              onPress={() => {
                setCreateName(product.name)
                setExistingProductWarning(product.name)
              }}
            >
              <Text style={{ color: colors.text, fontSize: 14 }}>{product.name}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      {existingProductWarning ? (
        <Text style={[styles.createWarningText, { color: colors.statusWarning }]}>
          {tr('Sản phẩm này đã có trong hệ thống, không thể tạo thêm.')}
        </Text>
      ) : null}

      <Text style={[styles.createLabel, { color: colors.sub }]}>{tr('Mã vạch')}</Text>
      <View style={styles.createBarcodeRow}>
        <TextInput
          style={[
            styles.createBarcodeInput,
            { backgroundColor: colors.bg, color: colors.text, borderColor: colors.border },
          ]}
          value={createBarcode}
          onChangeText={(text) => {
            setCreateBarcode(text)
            setCreateBarcodeWarning(null)
          }}
          placeholder={tr('Mã vạch (tuỳ chọn)')}
          placeholderTextColor={colors.sub}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={50}
        />
        <TouchableOpacity
          style={[styles.createBarcodeScanBtn, { backgroundColor: colors.accent }]}
          onPress={openCreateBarcodeScanner}
          disabled={isCreatingProduct || isUploadingCreateImage}
        >
          <Text style={{ color: colors.card, fontSize: 16 }}>📷</Text>
        </TouchableOpacity>
      </View>
      {createBarcodeWarning ? (
        <Text style={[styles.createWarningText, { color: colors.statusWarning }]}>{createBarcodeWarning}</Text>
      ) : null}
      <Text style={[styles.createSearchHintMuted, { color: colors.sub }]}>
        {tr('Hỏi anh/chị chủ xem hàng đã từng được nhập chưa để tránh tạo thừa tên cho cùng 1 sản phẩm')}
      </Text>

      <Text style={[styles.createLabel, { color: colors.sub }]}>{tr('Ảnh')}</Text>
      <View style={styles.createImageWrap}>
        {createImageUri ? (
          <>
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={() => setViewingImage(createImageUri)}
            >
              <ProductImage uri={createImageUri} style={styles.createImagePreview} />
            </TouchableOpacity>
            <View style={styles.createImageActions}>
              <TouchableOpacity onPress={showCreateImageOptions}>
                <Text style={{ color: colors.accent, fontSize: 13 }}>{tr('Đổi ảnh')}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setCreateImageUri(null)}>
                <Text style={{ color: colors.statusWarning, fontSize: 13 }}>{tr('Xóa ảnh')}</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : (
          <TouchableOpacity
            style={[styles.createImagePreview, styles.createImagePlaceholder, { backgroundColor: colors.border }]}
            activeOpacity={0.85}
            onPress={showCreateImageOptions}
          >
            <Text style={{ fontSize: 24 }}>📷</Text>
            <Text style={{ fontSize: 11, color: colors.sub, marginTop: 4 }}>{tr('Thêm ảnh')}</Text>
          </TouchableOpacity>
        )}
      </View>

      <Text style={[styles.createLabel, { color: colors.sub }]}>{tr('Ghi chú')}</Text>
      <TextInput
        style={[
          styles.createInput,
          styles.createNotesInput,
          { backgroundColor: colors.bg, color: colors.text, borderColor: colors.border },
        ]}
        value={createNotes}
        onChangeText={setCreateNotes}
        placeholder={tr('Ghi chú (tuỳ chọn)')}
        placeholderTextColor={colors.sub}
        multiline
        maxLength={500}
      />

      <Text style={[styles.createLabel, { color: colors.sub }]}>{tr('Nhóm (Cấp 1)')}</Text>
      <Pressable
        style={[styles.createSelectBtn, { backgroundColor: colors.bg, borderColor: colors.border }]}
        onPress={() => {
          setShowCreateCatL1((v) => !v)
          setShowCreateCatL2(false)
        }}
      >
        <Text style={{ color: createCategoryL1Id ? colors.text : colors.sub }}>
          {!createCategoryL1Id
            ? tr('Không phân loại')
            : productCategoriesL1.find((c) => c.id === createCategoryL1Id)?.name ?? tr('Không phân loại')}
        </Text>
      </Pressable>
      {showCreateCatL1 && (
        <View style={[styles.createOptionsWrap, { backgroundColor: colors.bg, borderColor: colors.border }]}>
          <TouchableOpacity
            style={[styles.createOptionRow, { borderBottomColor: colors.border }]}
            onPress={() => {
              setCreateCategoryL1Id(null)
              setCreateCategoryL2Id(null)
              setShowCreateCatL1(false)
            }}
          >
            <Text style={{ color: colors.text }}>{tr('Không phân loại')}</Text>
          </TouchableOpacity>
          {productCategoriesL1.map((cat) => (
            <TouchableOpacity
              key={cat.id}
              style={[styles.createOptionRow, { borderBottomColor: colors.border }]}
              onPress={() => {
                setCreateCategoryL1Id(cat.id)
                setCreateCategoryL2Id(null)
                setShowCreateCatL1(false)
              }}
            >
              <Text style={{ color: colors.text }}>{cat.name}</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}

      {!!createCategoryL1Id && (
        <>
          <Text style={[styles.createLabel, { color: colors.sub }]}>{tr('Loại (Cấp 2)')}</Text>
          <Pressable
            style={[styles.createSelectBtn, { backgroundColor: colors.bg, borderColor: colors.border }]}
            onPress={() => {
              setShowCreateCatL2((v) => !v)
              setShowCreateCatL1(false)
            }}
          >
            <Text style={{ color: createCategoryL2Id ? colors.text : colors.sub }}>
              {!createCategoryL2Id
                ? tr('Không phân loại')
                : productCategoriesL2.find((c) => c.id === createCategoryL2Id)?.name ?? tr('Không phân loại')}
            </Text>
          </Pressable>
          {showCreateCatL2 && (
            <View style={[styles.createOptionsWrap, { backgroundColor: colors.bg, borderColor: colors.border }]}>
              <TouchableOpacity
                style={[styles.createOptionRow, { borderBottomColor: colors.border }]}
                onPress={() => {
                  setCreateCategoryL2Id(null)
                  setShowCreateCatL2(false)
                }}
              >
                <Text style={{ color: colors.text }}>{tr('Không phân loại')}</Text>
              </TouchableOpacity>
              {createCategoryL2Options.map((cat) => (
                <TouchableOpacity
                  key={cat.id}
                  style={[styles.createOptionRow, { borderBottomColor: colors.border }]}
                  onPress={() => {
                    setCreateCategoryL2Id(cat.id)
                    setShowCreateCatL2(false)
                  }}
                >
                  <Text style={{ color: colors.text }}>{cat.name}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </>
      )}

      <View style={styles.createFormActions}>
        <TouchableOpacity
          style={[styles.createCancelBtn, { backgroundColor: colors.bg, borderColor: colors.border }]}
          onPress={onCancel}
          disabled={isCreatingProduct || isUploadingCreateImage}
        >
          <Text style={{ color: colors.text, fontWeight: '600' }}>{tr('Huỷ')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.createSaveBtn, { backgroundColor: colors.accent }]}
          onPress={() => void handleCreateProduct()}
          disabled={isCreatingProduct || isUploadingCreateImage || createSaveBlocked}
        >
          {isCreatingProduct || isUploadingCreateImage ? (
            <ActivityIndicator color={colors.card} />
          ) : (
            <Text style={{ color: colors.card, fontWeight: '700' }}>{saveLabel}</Text>
          )}
        </TouchableOpacity>
      </View>
      <ImageViewerModal uri={viewingImage} onClose={() => setViewingImage(null)} />
    </>
  )
}

const styles = StyleSheet.create({
  createModalTitle: { fontSize: 17, fontWeight: '700', marginBottom: 14 },
  createLabel: { fontSize: 12, marginBottom: 6, marginTop: 10 },
  createInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  createNotesInput: { minHeight: 72, textAlignVertical: 'top' },
  createBarcodeRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  createBarcodeInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  createBarcodeScanBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createImageWrap: { marginTop: 4 },
  createImagePreview: { width: 96, height: 96, borderRadius: 10 },
  createImagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  createImageActions: { flexDirection: 'row', gap: 16, marginTop: 8 },
  createSelectBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
  },
  createOptionsWrap: { borderWidth: 1, borderRadius: 10, marginTop: 6, overflow: 'hidden' },
  createOptionRow: { paddingHorizontal: 12, paddingVertical: 11, borderBottomWidth: StyleSheet.hairlineWidth },
  createFormActions: { flexDirection: 'row', gap: 10, marginTop: 20, marginBottom: 8 },
  createCancelBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createSaveBtn: {
    flex: 1,
    borderRadius: 10,
    paddingVertical: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  createSearchNoteAbove: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 4,
  },
  createSearchHintMuted: {
    fontSize: 12,
    lineHeight: 18,
    marginBottom: 8,
  },
  createProductList: {
    borderWidth: 1,
    borderRadius: 10,
    marginBottom: 8,
    overflow: 'hidden',
  },
  createProductRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  createWarningText: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
})
