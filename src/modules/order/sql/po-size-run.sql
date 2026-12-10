  SELECT 
      IIF(ISNULL(ord.or_custpoone, '') = '', ord.or_custpo, ord.or_custpoone) AS po,
      br.brand_name,
      CASE WHEN sfm.shoestyle_codecust IS NOT NULL 
         THEN CONCAT(sfm.shoestyle_codecust, '/', sfm.shoestyle_codefactory)
         ELSE sfm.shoestyle_codefactory END AS shoes_style,
      prod.color_sn,
      CONCAT(mand.mo_no, ' - ', mand.mo_noseq) AS mo_no,
      ordp.shipID AS ship_id,
      ordp.destCountry AS ship_dest_country,
      ordp.ship_type AS ship_type,
      CASE 
         WHEN ISNUMERIC(sr.size_numcode) = 1 THEN CAST(sr.size_numcode AS NVARCHAR) 
         WHEN LEFT(sr.size_numcode, 1) IN ('T', 'K') THEN SUBSTRING(sr.size_numcode, 2, LEN(sr.size_numcode))
      END AS [size_numcode], 
   SUM(CAST(sr.size_qty AS INT)) AS qty
   FROM wuerp_vnrd.dbo.ta_ordersizerun osr
   LEFT JOIN wuerp_vnrd.dbo.ta_ordermst ord
      ON ord.or_no = osr.or_no
      AND osr.isactive = 'Y'
      AND ord.isactive = 'Y'
   LEFT JOIN wuerp_vnrd.dbo.ta_productmst prod
      ON prod.mat_code = ord.mat_code
      AND prod.isactive = 'Y'
   LEFT JOIN wuerp_vnrd.dbo.ta_brand br 
      ON br.custbrand_id = ord.custbrand_id
      AND br.isactive = 'Y'
   LEFT JOIN wuerp_vnrd.dbo.ta_shoefactorymst sfm
      ON sfm.shoestyle_systemcodefty = prod.shoestyle_systemcodefty
      AND sfm.isactive = 'Y'
   LEFT JOIN wuerp_vnrd.dbo.ta_manufacturdet mand
      ON ord.or_no = mand.or_no
      AND mand.isactive = 'Y'
   LEFT JOIN DV_DATA_LAKE.dbo.dv_OrderProcessR05 ordp
      ON ordp.PO = IIF(ISNULL(ord.or_custpoone, '') = '', ord.or_custpo, ord.or_custpoone)
   CROSS APPLY (
      VALUES
         ([size_numcode01], [size_qty01] - ISNULL([size_qtycancel01], 0)),
         ([size_numcode02], [size_qty02] - ISNULL([size_qtycancel02], 0)),
         ([size_numcode03], [size_qty03] - ISNULL([size_qtycancel03], 0)),
         ([size_numcode04], [size_qty04] - ISNULL([size_qtycancel04], 0)),
         ([size_numcode05], [size_qty05] - ISNULL([size_qtycancel05], 0)),
         ([size_numcode06], [size_qty06] - ISNULL([size_qtycancel06], 0)),
         ([size_numcode07], [size_qty07] - ISNULL([size_qtycancel07], 0)),
         ([size_numcode08], [size_qty08] - ISNULL([size_qtycancel08], 0)),
         ([size_numcode09], [size_qty09] - ISNULL([size_qtycancel09], 0)),
         ([size_numcode10], [size_qty10] - ISNULL([size_qtycancel10], 0)),
         ([size_numcode11], [size_qty11] - ISNULL([size_qtycancel11], 0)),
         ([size_numcode12], [size_qty12] - ISNULL([size_qtycancel12], 0)),
         ([size_numcode13], [size_qty13] - ISNULL([size_qtycancel13], 0)),
         ([size_numcode14], [size_qty14] - ISNULL([size_qtycancel14], 0)),
         ([size_numcode15], [size_qty15] - ISNULL([size_qtycancel15], 0)),
         ([size_numcode16], [size_qty16] - ISNULL([size_qtycancel16], 0)),
         ([size_numcode17], [size_qty17] - ISNULL([size_qtycancel17], 0)),
         ([size_numcode18], [size_qty18] - ISNULL([size_qtycancel18], 0)),
         ([size_numcode19], [size_qty19] - ISNULL([size_qtycancel19], 0)),
         ([size_numcode20], [size_qty20] - ISNULL([size_qtycancel20], 0)),
         ([size_numcode21], [size_qty21] - ISNULL([size_qtycancel21], 0)),
         ([size_numcode22], [size_qty22] - ISNULL([size_qtycancel22], 0)),
         ([size_numcode23], [size_qty23] - ISNULL([size_qtycancel23], 0)),
         ([size_numcode24], [size_qty24] - ISNULL([size_qtycancel24], 0)),
         ([size_numcode25], [size_qty25] - ISNULL([size_qtycancel25], 0)),
         ([size_numcode26], [size_qty26] - ISNULL([size_qtycancel26], 0)),
         ([size_numcode27], [size_qty27] - ISNULL([size_qtycancel27], 0)),
         ([size_numcode28], [size_qty28] - ISNULL([size_qtycancel28], 0)),
         ([size_numcode29], [size_qty29] - ISNULL([size_qtycancel29], 0)),
         ([size_numcode30], [size_qty30] - ISNULL([size_qtycancel30], 0)),
         ([size_numcode31], [size_qty31] - ISNULL([size_qtycancel31], 0)),
         ([size_numcode32], [size_qty32] - ISNULL([size_qtycancel32], 0)),
         ([size_numcode33], [size_qty33] - ISNULL([size_qtycancel33], 0)),
         ([size_numcode34], [size_qty34] - ISNULL([size_qtycancel34], 0)),
         ([size_numcode35], [size_qty35] - ISNULL([size_qtycancel35], 0)),
         ([size_numcode36], [size_qty36] - ISNULL([size_qtycancel36], 0)),
         ([size_numcode37], [size_qty37] - ISNULL([size_qtycancel37], 0)),
         ([size_numcode38], [size_qty38] - ISNULL([size_qtycancel38], 0)),
         ([size_numcode39], [size_qty39] - ISNULL([size_qtycancel39], 0)),
         ([size_numcode40], [size_qty40] - ISNULL([size_qtycancel40], 0))
   ) sr ([size_numcode],[size_qty])
   WHERE sr.size_qty <> 0
      AND osr.isactive = 'Y'
      AND ord.isactive = 'Y'
      AND IIF(ISNULL(ord.or_custpoone, '') = '', ord.or_custpo, ord.or_custpoone) = @0
   GROUP BY 
      br.brand_name,
      prod.color_sn,
      IIF(ISNULL(ord.or_custpoone, '') = '', ord.or_custpo, ord.or_custpoone), 
      CONCAT(mand.mo_no, ' - ', mand.mo_noseq),
      CASE WHEN sfm.shoestyle_codecust IS NOT NULL 
         THEN CONCAT(sfm.shoestyle_codecust, '/', sfm.shoestyle_codefactory)
         ELSE sfm.shoestyle_codefactory END,
      CASE 
         WHEN ISNUMERIC(sr.size_numcode) = 1 THEN CAST(sr.size_numcode AS NVARCHAR) 
         WHEN LEFT(sr.size_numcode, 1) IN ('T', 'K') THEN SUBSTRING(sr.size_numcode, 2, LEN(sr.size_numcode))
      END,
      ordp.shipID,
      ordp.destCountry,
      ordp.ship_type